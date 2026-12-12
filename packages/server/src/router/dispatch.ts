import { writeHealth } from "../services/health-checker.js";
import { pauseForExhaustion } from "./availability.js";
import { automaticPriority, logRouteObservation, rankModels, repetitionProbe } from "./rank.js";
import { classifyFailure, learned, nativeBounds, remember, scopeFor, smallest } from "./limits.js";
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
  getProviderKey, isLocalOllama,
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
  let models = getRoutableModels({ wantsTools: req.wantsTools || Boolean(req.tools?.length) });
  const auto=automaticPriority();
  if(auto) models=rankModels(models,new Set(models.map(m=>m.id)));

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
    else if (resolved.family !== null) filtered = [...filtered,...models.filter(m=>!filtered.includes(m))];
  }

  const sticky = getSticky(req.sessionId);
  if (sticky && !auto) {
    filtered = [
      ...filtered.filter((m) => m.id === sticky),
      ...filtered.filter((m) => m.id !== sticky),
    ];
  }

  const out: RouteCandidate[] = [];
  const localRoutes = new Set<string>();
  for (const model of filtered) {

    const key = getProviderKey(model.providerId);
    if (!key?.enabled) continue;
    const def = getProvider(model.providerId) ?? PROVIDER_DEFINITIONS[model.providerId];
    if (!def || def.retired) continue;
    if (!modelPassesFreeFilter(model.providerId, model.upstreamId, model.isFree)) continue;
    const baseUrl = key.baseUrlOverride || def.baseUrl;
    if (!baseUrl) continue;
    const local = isLocalOllama(baseUrl);
    if (local) {
      if (localRoutes.has(model.upstreamId)) continue;
      localRoutes.add(model.upstreamId);
    }
    out.push({
      model,
      apiKey: local ? "anonymous" : key.apiKey,
      baseUrl,
      extraHeaders: local ? undefined : def.extraHeaders,
    });
  }
  if (req.wantsTools || req.tools?.length) {
    out.sort((a,b) => Number(b.model.supportsTools === true) - Number(a.model.supportsTools === true));
  }
  // Give every provider a chance before a large catalog consumes the attempt budget.
  const seen = new Set<string>();
  const first:RouteCandidate[] = [], rest:RouteCandidate[] = [];
  for (const route of out) {
    const id = route.model.providerId;
    (seen.has(id) ? rest : first).push(route);
    seen.add(id);
  }
  // Reserve a fallback slot for local inference when a large catalog fills the budget.
  const ordered=[...first,...rest];
  const budget=Number(getSetting("max_fallback_attempts") ?? "8");
  const localIndex=ordered.findIndex(c=>isLocalOllama(c.baseUrl));
  if (budget>1 && localIndex>=budget) ordered.splice(budget-1,0,ordered.splice(localIndex,1)[0]);
  return ordered;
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
const requestTimes = new Map<string, number[]>();
const budgets = new Map<string, { requests: number[]; tokens: number; at: number; limit: number }>();

function tokenBudget(model: ModelInfo) {
  if (!isFreeOnly()) return;
  const groq = model.providerId === "groq" && /^(openai\/gpt-oss-(120|20)b|qwen\/qwen3\.8-27b)$/.test(model.upstreamId);
  const limit = smallest(model.rateLimits?.tpm, groq ? 8000 : undefined);
  if (!limit) return;
  const now = Date.now();
  const budget = budgets.get(model.id) ?? { requests: [] as number[], tokens: limit, at: now, limit };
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
  const needsTools = !!(req.tools?.length || req.wantsTools || req.messages.some(m => m.role === "tool" || m.tool_calls?.length));
  const candidates = buildCandidates({ ...req, wantsTools: needsTools });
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
  let lastError = "No compatible models available";
  let lastStatus = 503;
  let retryAfter: number | undefined;

  const corrections = new Map<string, number>();
  const triedCorrection = new Set<string>();
  const blockedProviders = new Set<string>();
  const exhausted = new Set<string>();
  let earliest = Infinity;
  function noteExhausted(id:string, until:number) {
    exhausted.add(id);
    if (until<8640000000000000) earliest = Math.min(earliest, until);
  }
  const hasImages = messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === "image_url"));
  while (candidates.length) {
    if (attempts >= maxAttempts) break;
    const candidate = candidates.shift()!;
    const model = candidate.model;
    if (blockedProviders.has(model.providerId) || (hasImages && model.supportsVision === false)) continue;
    const scope = scopeFor(candidate);
    const known = learned(scope);
    if (known.noChat || (needsTools && known.noTools) || (hasImages && known.noVision)) continue;
    const providerCooldown = isCoolingDown(model.providerId, "*");
    const cool = providerCooldown.cooling ? providerCooldown : isCoolingDown(model.providerId, model.upstreamId);
    if (cool.cooling) {
      if (cool.reason === "payment" || cool.reason === "credits") noteExhausted(model.providerId,cool.untilMs!);
      if (cool.reason === "HTTP 429") earliest = Math.min(earliest,cool.untilMs!);
      if (!attempts && cool.reason === "HTTP 429") {
        lastStatus = 429;
        lastError = "Eligible routes are rate limited. Wait for the next reset or connect another free provider.";
        retryAfter = Math.min(retryAfter ?? Infinity, Math.ceil((cool.untilMs! - Date.now()) / 1000));
      }
      continue;
    }
    const native = await nativeBounds(candidate, scope);
    if (isCoolingDown(model.providerId,"*").cooling) continue;
    if (native.noChat || (needsTools && native.noTools) || (hasImages && native.noVision)) continue;
    const context = smallest(model.contextLength, native.context, known.context);
    // An unknown context is not permission to send an arbitrarily large MCP history.
    // Prefer a different route to truncating user messages or orphaning a tool call.
    const available = (context ?? 32768) - inputTokens;
    // Unverified endpoints must never inherit Claude's entire output budget.
    const output = smallest(model.maxCompletionTokens, native.output, known.output) ?? 4096;
    const cap = Math.min(output, available, corrections.get(scope) ?? Infinity,
      context ? Infinity : 4096, output > 65536 && !known.output ? 16384 : Infinity);
    if (cap < 1) {
      if (!attempts && lastStatus !== 429) {
        lastStatus = 400;
        lastError = context ? "Estimated input exceeds model context window" :
          "Estimated input exceeds the 32768-token safety budget for an unknown context window";
      }
      continue;
    }
    const budget = tokenBudget(model);
    const rpm = isFreeOnly() ? smallest(model.rateLimits?.rpm, model.providerId === "groq" ? 30 : undefined) : undefined;
    if (budget && inputTokens >= budget.limit) {
      if (!attempts && lastStatus !== 429) {
        lastStatus = 413;
        lastError = "Estimated input exceeds the free-tier tokens-per-minute limit for this route.";
      }
      continue;
    }
    if (budget && (budget.requests.length >= (rpm ?? Infinity) || budget.tokens < inputTokens + 1)) {
      if (!attempts) {
        lastStatus = 429;
        lastError = "Free-tier rate limit reached";
        const wait = Math.max(1, budget.requests.length >= (rpm ?? Infinity) ? budget.requests[0]+60000-Date.now() : 0,
          (inputTokens + 1 - budget.tokens) * 60000 / budget.limit);
        retryAfter = Math.min(retryAfter ?? Infinity, Math.ceil(wait / 1000));
      }
      continue;
    }
    if (rpm && !budget) {
      const now = Date.now();
      const times = (requestTimes.get(model.providerId) ?? []).filter(t => t > now-60000);
      if (times.length >= rpm) {
        if (!attempts) {
          lastStatus = 429;
          lastError = "Provider request limit reached";
          retryAfter = Math.max(1, Math.ceil((times[0]+60000-now)/1000));
        }
        continue;
      }
      times.push(now);
      requestTimes.set(model.providerId,times);
    }
    const maxTokens = Math.min(smallest(req.maxTokens) ?? 1024, cap,
      budget ? Math.floor(budget.tokens - inputTokens) : Infinity);
    if (budget) {
      budget.requests.push(Date.now());
      budget.tokens -= inputTokens;
    }
    function reconcile(snapshot: import("@freeflow/shared").RateLimitSnapshot | null) {
      if (!budget || !snapshot) return;
      if (snapshot.limitTokens && snapshot.limitTokens > 0) budget.limit = Math.min(budget.limit, snapshot.limitTokens);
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

    const options = {
      baseUrl: candidate.baseUrl, apiKey: candidate.apiKey, model: model.upstreamId,
      messages, timeoutMs, temperature: req.temperature, maxTokens,
      useCompletionParam: known.completionParam,
      tools: req.tools, toolChoice: req.toolChoice, parallelToolCalls: req.parallelToolCalls,
      topP: req.topP, stop: req.stop, extraHeaders: candidate.extraHeaders,
      signal: req.signal, freeOnlyModelGuard: freeGuard,
    };
    const started=Date.now();
    try {
      if (req.stream) {
        const gen = streamChatCompletion(options);

        // Force HTTP negotiation before committing the downstream SSE response.
        const first = await gen.next();
        if (first.done) throw new Error("Empty upstream stream");
        reconcile(first.value.rateLimit);
        const initialChunk = first.value.chunk;
        const firstByte=Date.now()-started;
        async function* mapped() {
          const repetition=repetitionProbe();
          let usedTools=false,complete=false,upstreamError=false;
          let lastLimit=first.value.rateLimit;
          function observe(chunk:typeof initialChunk) {
            upstreamError ||= !!chunk.error;
            for(const choice of chunk.choices??[]){
              if(typeof choice.delta?.content==="string")repetition.add(choice.delta.content);
              if(choice.finish_reason)complete=true;
              if(needsTools&&choice.delta?.tool_calls?.some(t=>t.id&&t.function?.name))usedTools=true;
            }
          }
          try {
            observe(initialChunk);
            yield initialChunk;
            for await (const item of gen) {
              observe(item.chunk);
              lastLimit=item.rateLimit??lastLimit;
              yield item.chunk;
            }
            if(!req.signal?.aborted)logRouteObservation(candidate,complete&&!upstreamError?"ok":"fail",firstByte,usedTools,repetition.repeated(),lastLimit);
          } catch (error) {
            if(!req.signal?.aborted)logRouteObservation(candidate,error instanceof ProviderHttpError&&[402,429].includes(error.status)?"quota":"fail",firstByte);
            // Output may already contain an MCP invocation. Never replay a committed stream.
            if (error instanceof ProviderHttpError) {
              const paused = pauseForExhaustion(model.providerId,error);
              if (!paused && shouldFailover(error.status)) {
                setCooldown(model.providerId,"*",Date.now()+cooldownSeconds(error)*1000,"HTTP "+error.status);
              }
            }
            throw error;
          } finally {
            await gen.return(undefined);
          }
        }

        // For streaming we return a placeholder result + stream generator
        writeHealth(model.providerId,true,Date.now()-started,null);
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

      const result = await chatCompletion(options);

      reconcile(result.rateLimit);
      const repetition=repetitionProbe();
      for(const choice of result.choices)if(typeof choice.message.content==="string")repetition.add(choice.message.content);
      logRouteObservation(candidate,result.choices.length?"ok":"fail",Date.now()-started,
        needsTools&&result.choices.some(c=>c.message.tool_calls?.some(t=>t.id&&t.function?.name)),
        repetition.repeated(),result.rateLimit);
      writeHealth(model.providerId,true,Date.now()-started,null);
      setSticky(req.sessionId, candidate.model.id);
      return { ok: true, result, candidate, attempts };
    } catch (err) {
      if (err instanceof ProviderHttpError) {
        reconcile(err.rateLimit);
        logRouteObservation(candidate,err.status>=500||err.status===408?"fail":"quota",Date.now()-started,false,false,err.rateLimit);
        lastError = redactSecrets(err.message);
        lastStatus = err.status;
        retryAfter = err.retryAfterSeconds;
        const payment = pauseForExhaustion(model.providerId,err);
        if (payment) {
          noteExhausted(model.providerId,payment.until);
          blockedProviders.add(model.providerId);
          continue;
        }
        if ([400,404,405,413,415,422].includes(err.status)) {
          const failure = classifyFailure(err.body || err.message, maxTokens, inputTokens);
          if (failure.kind === "tools") remember(scope, {noTools:true});
          if (failure.kind === "vision") remember(scope, {noVision:true});
          if (failure.kind === "model") remember(scope, {noChat:true});
          if (failure.kind === "output") remember(scope, {output:failure.output});
          if (failure.kind === "context" && failure.context) remember(scope, {context:failure.context});
          if (failure.kind === "parameter") remember(scope, {completionParam:true});
          const corrected = failure.kind === "output" ? failure.output :
            failure.kind === "context" ? failure.retry :
            failure.kind === "shrink" ? Math.min(2048, Math.floor(maxTokens / 2)) :
            failure.kind === "parameter" && !known.completionParam ? maxTokens : 0;
          // Retry only before returning a stream. Every correction rechecks policy and quota.
          if (corrected > 0 && !triedCorrection.has(scope)) {
            triedCorrection.add(scope);
            corrections.set(scope, corrected);
            candidates.unshift(candidate);
          }
          if (failure.kind !== "other" || [404,405,413,415].includes(err.status)) continue;
        }
        if (shouldFailover(err.status)) {
          const seconds = cooldownSeconds(err);
          if (err.status >= 500 || err.status === 408) {
            blockedProviders.add(model.providerId);
            setCooldown(model.providerId, "*", Date.now()+seconds*1000, "HTTP "+err.status);
          }
          if (err.status === 429) {
            lastError = "No eligible route succeeded. Rate limit reached for "+model.providerId+". Retry after the reset or connect another free provider.";
            earliest = Math.min(earliest, Date.now()+seconds*1000);
            retryAfter = seconds;
            if (model.providerId !== "groq") {
              blockedProviders.add(model.providerId);
              setCooldown(model.providerId, "*", Date.now()+seconds*1000, "HTTP 429");
            }
          }
          setCooldown(
            candidate.model.providerId,
            candidate.model.upstreamId,
            Date.now() + seconds * 1000,
            `HTTP ${err.status}`,
          );
          continue;
        }
        // Authentication failures apply to the credential, not just this model.
        if (err.status === 401 || err.status === 403) {
          blockedProviders.add(model.providerId);
          setCooldown(
            candidate.model.providerId,
            candidate.model.upstreamId,
            Date.now() + 300_000,
            `HTTP ${err.status}`,
          );
          continue;
        }
        return {ok:false,status:lastStatus,error:lastError,attempts};
      }
      if (req.signal?.aborted) break;
      logRouteObservation(candidate,"fail",Date.now()-started);
      blockedProviders.add(model.providerId);
      setCooldown(model.providerId,"*",Date.now()+60000,"Network failure");
      lastError = redactSecrets(err instanceof Error ? err.message : String(err));
      lastStatus = 502;
    }
  }

  if (exhausted.size) {
    const retry = Number.isFinite(earliest) ? Math.max(1,Math.ceil((earliest-Date.now())/1000)) : undefined;
    const message = "No eligible route succeeded. Free credits exhausted or payment required for " +
      [...exhausted].join(", ") + ". " + (retry ? "Next retry in "+retry+" seconds. " : "") +
      "Use Refresh status in Providers after the allowance resets, or connect another free provider or local Ollama.";
    return {ok:false,status:429,error:message,retryAfterSeconds:retry,attempts};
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
