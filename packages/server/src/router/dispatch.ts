import {
  PROVIDER_DEFINITIONS,
  getProvider,
  type ChatMessage,
  type ProviderId,
} from "@freeflow/shared";
import { getSetting } from "../db/schema.js";
import {
  chatCompletion,
  streamChatCompletion,
  ProviderHttpError,
  type ProviderCompletionResult,
} from "../providers/openai-compat.js";
import { setCooldown, isCoolingDown } from "./cooldown.js";
import {
  getProviderKey,
  getRoutableModels,
  isFreeOnly,
  modelPassesFreeFilter,
  resolveAnthropicModel,
} from "./models.js";
import type { ModelInfo } from "@freeflow/shared";
import { getDb } from "../db/schema.js";
import { generateId, redactSecrets } from "../security/crypto.js";

export interface RouteCandidate {
  model: ModelInfo;
  apiKey: string;
  baseUrl: string;
  extraHeaders?: Record<string, string>;
}

export interface DispatchRequest {
  messages: ChatMessage[];
  requestedModel: string;
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  tools?: unknown[];
  toolChoice?: unknown;
  parallelToolCalls?: boolean;
  topP?: number;
  stop?: string | string[];
  wantsTools?: boolean;
  sessionId?: string;
  signal?: AbortSignal;
}

export interface DispatchSuccess {
  ok: true;
  result: ProviderCompletionResult;
  candidate: RouteCandidate;
  attempts: number;
  stream?: AsyncGenerator<import("../anthropic/sse.js").OpenAiStreamChunk>;
}

export interface DispatchFailure {
  ok: false;
  error: string;
  status: number;
  attempts: number;
  retryAfterSeconds?: number;
}

function stickyKey(sessionId: string | undefined, scope: string): string | null {
  if (!sessionId) return null;
  return `${scope}:${sessionId}`;
}

function getSticky(sessionId: string | undefined, scope = "auto"): string | null {
  const key = stickyKey(sessionId, scope);
  if (!key) return null;
  const row = getDb()
    .prepare("SELECT model_id FROM sticky_sessions WHERE session_key = ?")
    .get(key) as { model_id: string } | undefined;
  return row?.model_id ?? null;
}

function setSticky(sessionId: string | undefined, modelId: string, scope = "auto"): void {
  const key = stickyKey(sessionId, scope);
  if (!key) return;
  getDb()
    .prepare(
      `INSERT INTO sticky_sessions (session_key, model_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(session_key) DO UPDATE SET model_id = excluded.model_id, updated_at = excluded.updated_at`,
    )
    .run(key, modelId, new Date().toISOString());
}

function buildCandidates(req: DispatchRequest): RouteCandidate[] {
  const resolved = resolveAnthropicModel(req.requestedModel);
  const target = resolved.target;
  const models = getRoutableModels({ wantsTools: req.wantsTools || Boolean(req.tools?.length) });

  let filtered = models;
  if (target !== "auto" && !target.startsWith("auto:")) {
    filtered = models.filter(
      (m) =>
        m.id === target ||
        m.upstreamId === target ||
        m.id.endsWith(`/${target}`) ||
        m.displayName === target,
    );
    // If pin misses, fall back to full pool rather than hard-fail mid-session
    if (filtered.length === 0) filtered = models;
  }

  const sticky = getSticky(req.sessionId);
  if (sticky) {
    filtered = [
      ...filtered.filter((m) => m.id === sticky),
      ...filtered.filter((m) => m.id !== sticky),
    ];
  }

  const out: RouteCandidate[] = [];
  for (const model of filtered) {

    const key = getProviderKey(model.providerId);
    if (!key?.enabled) continue;
    const def = getProvider(model.providerId) ?? PROVIDER_DEFINITIONS[model.providerId];
    if (!def || def.retired) continue;
    if (!modelPassesFreeFilter(model.providerId, model.upstreamId, model.isFree)) continue;
    const baseUrl = key.baseUrlOverride || def.baseUrl;
    if (!baseUrl) continue;
    out.push({
      model,
      apiKey: key.apiKey,
      baseUrl,
      extraHeaders: def.extraHeaders,
    });
  }
  if (req.wantsTools || req.tools?.length) {
    out.sort((a,b) => Number(b.model.supportsTools === true) - Number(a.model.supportsTools === true));
  }
  return out;
}

function cooldownSeconds(err: ProviderHttpError): number {
  if (err.retryAfterSeconds && Number.isFinite(err.retryAfterSeconds)) {
    return Math.max(1, Math.ceil(err.retryAfterSeconds));
  }
  const def = Number(getSetting("cooldown_default_seconds") ?? "60");
  return def;
}

function shouldFailover(status: number): boolean {
  return status === 429 || status >= 500 || status === 408;
}

// Groq free quotas are per model. Reserve locally before awaiting network I/O,
// then reconcile with the account-wide remaining tokens returned by Groq.
const budgets = new Map<string, { requests: number[]; tokens: number; at: number; limit: number }>();

function groqBudget(model: ModelInfo) {
  if (model.providerId !== "groq" || !isFreeOnly() ||
      !/^(openai\/gpt-oss-(120|20)b|qwen\/qwen3\.8-27b)$/.test(model.upstreamId)) return;
  const now = Date.now();
  const budget = budgets.get(model.id) ?? { requests: [] as number[], tokens: 8000, at: now, limit: 8000 };
  budget.requests = budget.requests.filter(t => t > now - 60000);
  budget.tokens = Math.min(budget.limit, budget.tokens + (now - budget.at) * budget.limit / 60000);
  budget.at = now;
  budgets.set(model.id, budget);
  return budget;
}

export async function dispatchCompletion(
  req: DispatchRequest,
): Promise<DispatchSuccess | DispatchFailure> {
  const maxAttempts = Number(getSetting("max_fallback_attempts") ?? "8");
  const timeoutMs = Number(getSetting("request_timeout_ms") ?? "120000");
  const candidates = buildCandidates(req);
  // A tool result must retain its matching assistant call on every attempt.
  const messages = req.messages;
  const prompt = JSON.stringify({ messages, tools: req.tools, tool_choice: req.toolChoice });
  const inputTokens = Math.ceil(Buffer.byteLength(prompt) / 3) + messages.length * 4 + 32;

  if (candidates.length === 0) {
    return {
      ok: false,
      error:
        "No routable models. Add provider API keys and refresh models. With freeOnly enabled, only free-capable providers are used.",
      status: 503,
      attempts: 0,
    };
  }

  let attempts = 0;
  let lastError = "All providers failed";
  let lastStatus = 502;
  let retryAfter: number | undefined;

  for (const candidate of candidates) {
    if (attempts >= maxAttempts) break;
    const model = candidate.model;
    const cool = isCoolingDown(model.providerId, model.upstreamId);
    if (cool.cooling) {
      if (!attempts && cool.reason === "HTTP 429") {
        lastStatus = 429;
        lastError = "Model rate limit reached";
        retryAfter = Math.min(retryAfter ?? Infinity, Math.ceil((cool.untilMs! - Date.now()) / 1000));
      }
      continue;
    }
    const available = (model.contextLength ?? Infinity) - inputTokens;
    const cap = Math.min(model.maxCompletionTokens ?? Infinity, available);
    if (cap < 1) {
      if (!attempts && lastStatus !== 429) {
        lastStatus = 400;
        lastError = "Input exceeds model context window";
      }
      continue;
    }
    const budget = groqBudget(model);
    if (budget && inputTokens >= budget.limit) {
      if (!attempts && lastStatus !== 429) {
        lastStatus = 413;
        lastError = "Estimated input exceeds Groq free TPM. Shorten the conversation or use Claude Code simple mode.";
      }
      continue;
    }
    if (budget && (budget.requests.length >= 30 || budget.tokens < inputTokens + 1)) {
      if (!attempts) {
        lastStatus = 429;
        lastError = "Groq free rate limit reached";
        const wait = Math.max(1, (budget.requests[0] ?? 0) + 60000 - Date.now(),
          (inputTokens + 1 - budget.tokens) * 60000 / budget.limit);
        retryAfter = Math.min(retryAfter ?? Infinity, Math.ceil(wait / 1000));
      }
      continue;
    }
    const maxTokens = Math.min(req.maxTokens ?? 1024, cap,
      budget ? Math.floor(budget.tokens - inputTokens) : Infinity);
    if (budget) {
      budget.requests.push(Date.now());
      budget.tokens -= inputTokens;
    }
    function reconcile(snapshot: import("@freeflow/shared").RateLimitSnapshot | null) {
      if (!budget || !snapshot) return;
      if (snapshot.limitTokens && snapshot.limitTokens > 0) budget.limit = snapshot.limitTokens;
      if (snapshot.remainingTokens != null && Number.isFinite(snapshot.remainingTokens)) {
        budget.tokens = Math.min(budget.tokens, snapshot.remainingTokens);
        budget.at = Date.now();
      }
    }
    attempts += 1;
    retryAfter = undefined;

    const freeGuard = (modelId: string) => {
      if (!isFreeOnly()) return true;
      return modelPassesFreeFilter(candidate.model.providerId, modelId, candidate.model.isFree);
    };

    try {
      if (req.stream) {
        const gen = streamChatCompletion({
          baseUrl: candidate.baseUrl,
          apiKey: candidate.apiKey,
          model: candidate.model.upstreamId,
          messages,
          timeoutMs,
          temperature: req.temperature,
          maxTokens,
          tools: req.tools,
          toolChoice: req.toolChoice,
          parallelToolCalls: req.parallelToolCalls,
          topP: req.topP,
          stop: req.stop,
          extraHeaders: candidate.extraHeaders,
          signal: req.signal,
          freeOnlyModelGuard: freeGuard,
        });

        // Force HTTP negotiation before committing the downstream SSE response.
        const first = await gen.next();
        if (first.done) throw new Error("Empty upstream stream");
        reconcile(first.value.rateLimit);
        const initialChunk = first.value.chunk;
        async function* mapped() {
          yield initialChunk;
          for await (const item of gen) {
            yield item.chunk;
          }
        }

        // For streaming we return a placeholder result + stream generator
        setSticky(req.sessionId, candidate.model.id);
        return {
          ok: true,
          result: {
            id: generateId("chatcmpl"),
            model: candidate.model.upstreamId,
            choices: [],
            rateLimit: null,
            rawStatus: 200,
          },
          candidate,
          attempts,
          stream: mapped(),
        };
      }

      const result = await chatCompletion({
        baseUrl: candidate.baseUrl,
        apiKey: candidate.apiKey,
        model: candidate.model.upstreamId,
        messages,
        timeoutMs,
        temperature: req.temperature,
        maxTokens,
        tools: req.tools,
        toolChoice: req.toolChoice,
        parallelToolCalls: req.parallelToolCalls,
        topP: req.topP,
        stop: req.stop,
        extraHeaders: candidate.extraHeaders,
        signal: req.signal,
        freeOnlyModelGuard: freeGuard,
      });

      reconcile(result.rateLimit);
      setSticky(req.sessionId, candidate.model.id);
      return { ok: true, result, candidate, attempts };
    } catch (err) {
      if (err instanceof ProviderHttpError) {
        reconcile(err.rateLimit);
        lastError = redactSecrets(err.message);
        lastStatus = err.status;
        retryAfter = err.retryAfterSeconds;
        if (shouldFailover(err.status)) {
          const seconds = cooldownSeconds(err);
          if (err.status === 429) retryAfter = seconds;
          setCooldown(
            candidate.model.providerId,
            candidate.model.upstreamId,
            Date.now() + seconds * 1000,
            `HTTP ${err.status}`,
          );
          continue;
        }
        if (err.status !== 401 && err.status !== 403) break;
        // Non-retryable (auth etc.) — try next provider still, but cool briefly on 401/403
        if (err.status === 401 || err.status === 403) {
          setCooldown(
            candidate.model.providerId,
            candidate.model.upstreamId,
            Date.now() + 300_000,
            `HTTP ${err.status}`,
          );
          continue;
        }
        continue;
      }
      lastError = redactSecrets(err instanceof Error ? err.message : String(err));
      lastStatus = 502;
    }
  }

  return {
    ok: false,
    error: lastError,
    status: lastStatus,
    attempts,
    retryAfterSeconds: retryAfter,
  };
}

export function logRequest(entry: {
  surface: string;
  modelRequested: string;
  modelUsed: string | null;
  providerId: ProviderId | null;
  status: string;
  statusCode: number;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  error: string | null;
  streamed: boolean;
  fallbackAttempts: number;
  sessionId?: string;
}): void {
  const id = generateId("req");
  const createdAt = new Date().toISOString();
  getDb()
    .prepare(
      `INSERT INTO request_logs (
        id, created_at, surface, model_requested, model_used, provider_id,
        status, status_code, latency_ms, prompt_tokens, completion_tokens,
        error, streamed, fallback_attempts, session_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      createdAt,
      entry.surface,
      entry.modelRequested,
      entry.modelUsed,
      entry.providerId,
      entry.status,
      entry.statusCode,
      entry.latencyMs,
      entry.promptTokens,
      entry.completionTokens,
      entry.error ? redactSecrets(entry.error) : null,
      entry.streamed ? 1 : 0,
      entry.fallbackAttempts,
      entry.sessionId ?? null,
    );

  if (entry.providerId && (entry.promptTokens || entry.completionTokens)) {
    const date = createdAt.slice(0, 10);
    getDb()
      .prepare(
        `INSERT INTO token_usage_daily (date, provider_id, prompt_tokens, completion_tokens, request_count)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(date, provider_id) DO UPDATE SET
           prompt_tokens = prompt_tokens + excluded.prompt_tokens,
           completion_tokens = completion_tokens + excluded.completion_tokens,
           request_count = request_count + 1`,
      )
      .run(
        date,
        entry.providerId,
        entry.promptTokens ?? 0,
        entry.completionTokens ?? 0,
      );
  }
}
