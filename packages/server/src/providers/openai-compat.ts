import { quotaReset, resetSeconds } from "../router/availability.js";
import type { ChatCompletionRequest, ChatMessage, RateLimitSnapshot, UsageInfo } from "@freeflow/shared";
import { redactSecrets } from "../security/crypto.js";

export interface ProviderCallOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  timeoutMs: number;
  stream?: boolean;
  temperature?: number;
  maxTokens?: number;
  useCompletionParam?: boolean;
  tools?: unknown[];
  toolChoice?: unknown;
  parallelToolCalls?: boolean;
  topP?: number;
  stop?: string | string[];
  extraHeaders?: Record<string, string>;
  signal?: AbortSignal;
  /** Strip fields that strict OpenAI-compat upstreams reject. */
  freeOnlyModelGuard?: (model: string) => boolean;
}

export interface ProviderCompletionResult {
  id: string;
  model: string;
  choices: Array<{
    index: number;
    message: ChatMessage;
    finish_reason: string | null;
  }>;
  usage?: UsageInfo;
  rateLimit: RateLimitSnapshot | null;
  rawStatus: number;
  safeguard_results?: unknown;
}

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    public status: number,
    public body: string,
    public retryAfterSeconds?: number,
    public rateLimit: RateLimitSnapshot | null = null,
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

function parseRateLimitHeaders(headers: Headers): RateLimitSnapshot | null {
  const remainingRequests = headers.get("x-ratelimit-remaining-requests");
  const remainingTokens = headers.get("x-ratelimit-remaining-tokens");
  const limitRequests = headers.get("x-ratelimit-limit-requests");
  const limitTokens = headers.get("x-ratelimit-limit-tokens");
  const retryAfter = Math.max(resetSeconds(headers.get("retry-after")) ?? 0, quotaReset(headers) ?? 0) || undefined;
  if (
    remainingRequests == null &&
    remainingTokens == null &&
    limitRequests == null &&
    limitTokens == null &&
    retryAfter == null
  ) {
    return null;
  }
  return {
    remainingRequests: remainingRequests != null ? Number(remainingRequests) : undefined,
    remainingTokens: remainingTokens != null ? Number(remainingTokens) : undefined,
    limitRequests: limitRequests != null ? Number(limitRequests) : undefined,
    limitTokens: limitTokens != null ? Number(limitTokens) : undefined,
    resetRequests: headers.get("x-ratelimit-reset-requests") ?? undefined,
    resetTokens: headers.get("x-ratelimit-reset-tokens") ?? undefined,
    retryAfterSeconds: retryAfter,
    source: "response_headers",
    capturedAt: new Date().toISOString(),
  };
}

function buildBody(opts: ProviderCallOptions): ChatCompletionRequest {
  const body: ChatCompletionRequest = {
    model: opts.model,
    messages: opts.messages,
    stream: opts.stream ?? false,
  };
  if (opts.temperature != null) body.temperature = opts.temperature;
  if (opts.maxTokens != null) {
    if (opts.useCompletionParam) Object.assign(body, {max_completion_tokens:opts.maxTokens});
    else body.max_tokens = opts.maxTokens;
  }
  if (opts.tools) body.tools = opts.tools;
  if (opts.toolChoice != null) body.tool_choice = opts.toolChoice;
  if (opts.parallelToolCalls != null) body.parallel_tool_calls = opts.parallelToolCalls;
  if (opts.topP != null) body.top_p = opts.topP;
  if (opts.stop != null) body.stop = opts.stop;
  return body;
}

const ANON_MARKERS = new Set(["", "__anonymous__", "anonymous", "none"]);

/** Build auth headers; omit Authorization for anonymous/free sandboxes. */
export function buildUpstreamHeaders(
  apiKey: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...extra,
  };
  const key = apiKey?.trim() ?? "";
  if (!ANON_MARKERS.has(key.toLowerCase()) && key.length > 0) {
    headers.authorization = `Bearer ${key}`;
  }
  return headers;
}

export async function chatCompletion(opts: ProviderCallOptions): Promise<ProviderCompletionResult> {
  if (opts.freeOnlyModelGuard && !opts.freeOnlyModelGuard(opts.model)) {
    throw new ProviderHttpError(
      `Model '${opts.model}' blocked by freeOnly policy`,
      403,
      "freeOnly",
    );
  }

  const url = `${opts.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const signal = opts.signal
    ? AbortSignal.any([controller.signal, opts.signal])
    : controller.signal;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: buildUpstreamHeaders(opts.apiKey, opts.extraHeaders),
      body: JSON.stringify(buildBody({ ...opts, stream: false })),
      signal,
    });

    const rateLimit = parseRateLimitHeaders(res.headers);
    const text = await res.text();

    if (!res.ok) {
      const retryAfter = rateLimit?.retryAfterSeconds;
      throw new ProviderHttpError(
        redactSecrets(`Upstream ${res.status}: ${text.slice(0, 400)}`),
        res.status,
        text,
        retryAfter,
        rateLimit,
      );
    }

    const json = JSON.parse(text) as ProviderCompletionResult & { safeguard_results?: unknown };
    if (!Array.isArray(json.choices) || !json.choices.length) {
      const code = Number((json as {error?:{code?:number}}).error?.code);
      throw new ProviderHttpError("No chat choices returned", code >= 400 && code <= 599 ? code : "error" in json ? 400 : 502, text, rateLimit?.retryAfterSeconds, rateLimit);
    }
    return {
      id: json.id ?? "chatcmpl_unknown",
      model: json.model ?? opts.model,
      choices: json.choices,
      usage: json.usage,
      rateLimit,
      rawStatus: res.status,
      safeguard_results: json.safeguard_results,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function* streamChatCompletion(
  opts: ProviderCallOptions,
): AsyncGenerator<{
  chunk: import("../anthropic/sse.js").OpenAiStreamChunk;
  rateLimit: RateLimitSnapshot | null;
  status: number;
}> {
  if (opts.freeOnlyModelGuard && !opts.freeOnlyModelGuard(opts.model)) {
    throw new ProviderHttpError(
      `Model '${opts.model}' blocked by freeOnly policy`,
      403,
      "freeOnly",
    );
  }

  const url = `${opts.baseUrl.replace(/\/$/, "")}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  const signal = opts.signal
    ? AbortSignal.any([controller.signal, opts.signal])
    : controller.signal;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        ...buildUpstreamHeaders(opts.apiKey, opts.extraHeaders),
        accept: "text/event-stream",
      },
      body: JSON.stringify(buildBody({ ...opts, stream: true })),
      signal,
    });

    const rateLimit = parseRateLimitHeaders(res.headers);
    if (!res.ok) {
      const text = await res.text();
      throw new ProviderHttpError(
        redactSecrets(`Upstream ${res.status}: ${text.slice(0, 400)}`),
        res.status,
        text,
        rateLimit?.retryAfterSeconds,
        rateLimit,
      );
    }

    if (!res.body) throw new ProviderHttpError("Empty stream body", 502, "");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split("\n");
      buffer = parts.pop() ?? "";
      for (const line of parts) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") return;
        let chunk;
        try { chunk = JSON.parse(data); } catch { continue; }
        if (chunk.error) {
          const code = Number(chunk.error.code ?? chunk.error.status);
          throw new ProviderHttpError("Upstream stream error", code >= 400 && code <= 599 ? code : 400, data, rateLimit?.retryAfterSeconds, rateLimit);
        }
        // Role-only preambles are not output. A later SSE error can still fail over.
        if (chunk.choices?.length && chunk.choices.every((c: {delta?:Record<string,unknown>;finish_reason?:string}) =>
          !c.finish_reason && !c.delta?.content && !c.delta?.tool_calls && Object.keys(c.delta ?? {}).every(k=>["role","content"].includes(k)))) continue;
        yield { chunk, rateLimit, status: res.status };
      }
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

export async function listModels(
  baseUrl: string,
  apiKey: string,
  extraHeaders?: Record<string, string>,
  timeoutMs = 30_000,
): Promise<Array<{ id: string; created?: number; owned_by?: string; [key: string]: unknown }>> {
  const url = `${baseUrl.replace(/\/$/, "")}/models`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: buildUpstreamHeaders(apiKey, extraHeaders),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new ProviderHttpError(
        redactSecrets(`List models ${res.status}: ${text.slice(0, 200)}`),
        res.status,
        text,
        parseRateLimitHeaders(res.headers)?.retryAfterSeconds,
      );
    }
    const json = (await res.json()) as {
      data?: Array<{ id: string; created?: number; owned_by?: string; [key: string]: unknown }>;
    };
    return json.data ?? [];
  } finally {
    clearTimeout(timer);
  }
}
