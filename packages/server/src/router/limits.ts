import { createHash } from "node:crypto";
import { getDb } from "../db/schema.js";
import type { RouteCandidate } from "./dispatch.js";

export function smallest(...values: unknown[]): number | undefined {
  const valid = values.map(v => typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v)
    .filter((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0);
  return valid.length ? Math.min(...valid) : undefined;
}

export function metadata(m: Record<string, unknown>) {
  const top = m.top_provider as Record<string, unknown> | undefined;
  const limits = m.limits as Record<string, unknown> | undefined;
  return {
    output: smallest(m.max_completion_tokens, m.max_output_tokens, m.max_tokens,
      m.maxOutputTokens, m.outputTokenLimit, m.max_new_tokens, top?.max_completion_tokens,
      limits?.max_output_tokens, limits?.max_completion_tokens),
    context: smallest(m.context_length, m.context_window, m.max_context_length, m.contextLength,
      m.context_window_size, m.max_model_len, m.max_position_embeddings, m.inputTokenLimit,
      top?.context_length, limits?.context_window),
  };
}

interface Bounds {
  output?: number;
  context?: number;
  noTools?: boolean;
  noVision?: boolean;
  noChat?: boolean;
  completionParam?: boolean;
}

export function scopeFor(c: Pick<RouteCandidate,"baseUrl"|"model">) {
  // URLs can contain access tokens. Never store them in the capability cache.
  return createHash("sha256").update(JSON.stringify([
    c.model.providerId, c.baseUrl.replace(/\/+$/, ""), c.model.upstreamId,
  ])).digest("hex");
}

export function learned(scope: string): Bounds {
  const row = getDb().prepare("SELECT bounds FROM route_bounds WHERE scope=? AND expires>?")
    .get(scope, Date.now()) as {bounds:string} | undefined;
  return row ? JSON.parse(row.bounds) : {};
}

export function remember(scope: string, patch: Bounds) {
  const old = learned(scope);
  const next = { ...old, ...patch, output: smallest(old.output, patch.output),
    context: smallest(old.context, patch.context) };
  getDb().prepare("INSERT OR REPLACE INTO route_bounds(scope,bounds,expires) VALUES(?,?,?)")
    .run(scope, JSON.stringify(next), Date.now() + 86400000);
}

const ollamaCache = new Map<string, {until:number; bounds:Bounds}>();
// Cohere's compatibility catalog omits context and capability data.
let cohereCatalog: {expires:number; entries: Map<string, Bounds>} | undefined;
async function cohereBounds(c: RouteCandidate): Promise<Bounds> {
  if (!cohereCatalog || cohereCatalog.expires <= Date.now()) {
    const entries = new Map<string, Bounds>();
    try {
      const res = await fetch("https://api.cohere.ai/v1/models?page_size=100", {
        headers:{authorization:"Bearer " + c.apiKey}, redirect:"error", signal:AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const catalog = await res.json() as {models:{name:string;context_length?:number;features?:string[];endpoints?:string[]}[]};
        for (const m of catalog.models) {
          entries.set(m.name, {
            context:smallest(m.context_length), output:metadata({...m}).output,
            noChat:Array.isArray(m.endpoints) && !m.endpoints.includes("chat"),
            noTools:Array.isArray(m.features) && !m.features.includes("tools"),
            noVision:Array.isArray(m.features) && !m.features.includes("vision"),
          });
        }
      }
    } catch { /* Continue with the compatibility catalog and conservative defaults. */ }
    cohereCatalog = {entries, expires:Date.now()+(entries.size ? 3600000 : 60000)};
  }
  return cohereCatalog.entries.get(c.model.upstreamId) ?? {};
}

export async function nativeBounds(c: RouteCandidate, scope: string): Promise<Bounds> {
  if (c.model.providerId === "cohere" && c.baseUrl.replace(/\/$/,"") === "https://api.cohere.ai/compatibility/v1") {
    return cohereBounds(c);
  }
  if (!URL.canParse(c.baseUrl)) return {noChat:true};
  const u = new URL(c.baseUrl);
  if (u.port !== "11434" && !c.model.upstreamId.includes(":") && c.model.providerId !== "ollama") return {};
  if (u.port !== "11434" && !["localhost","127.0.0.1","[::1]"].includes(u.hostname)) return {};
  const root = c.baseUrl.replace(/\/v1\/?$/, "").replace(/\/$/, "");
  const model = c.model.upstreamId;
  // Do not forward credentials to a different API or follow redirects.
  const read = async (path:string, post=false) => {
    const res = await fetch(root + path, { signal: AbortSignal.timeout(2000), redirect:"error",
      ...(post ? { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({model}) } : {}) });
    if (!res.ok) throw new Error("No Ollama metadata");
    return await res.json() as Record<string, unknown>;
  };
  try {
    let entry = ollamaCache.get(scope);
    if (!entry || entry.until < Date.now()) {
      const show = await read("/api/show", true);
      const caps = Array.isArray(show.capabilities) ? show.capabilities : [];
      const info = Object.entries(show.model_info ?? {}).filter(([k]) => k.endsWith(".context_length"));
      const params = String(show.parameters ?? "");
      const bounds = {
        context: smallest(...info.map(([,v]) => v), params.match(/\bnum_ctx\s+(\d+)/)?.[1]),
        output: smallest(params.match(/\bnum_predict\s+(\d+)/)?.[1]),
        noChat: caps.length > 0 && !caps.includes("completion"),
        noVision: caps.length > 0 && !caps.includes("vision"),
        noTools: caps.length > 0 && !caps.includes("tools"),
      };
      entry = { bounds, until: Date.now()+60000 };
      ollamaCache.set(scope, entry);
    }
    const ps = await read("/api/ps").catch(() => undefined);
    const active = Array.isArray(ps?.models) ? ps.models.find(m => m.name === model || m.model === model) : null;
    // The trained context length can be far larger than the runner's allocation.
    return { ...entry.bounds, context: smallest(entry.bounds.context, smallest(active?.context_length) ?? 4096) };
  } catch {
    return u.port === "11434" ? {context:4096} : {};
  }
}

export function classifyFailure(body: string, sent: number, estimated: number) {
  let message = body;
  try {
    const json = JSON.parse(body);
    message = [json.error?.code,json.error?.message ?? json.error,json.message,json.detail,json.error_type]
      .map(x => typeof x === "object" ? JSON.stringify(x) : x).filter(Boolean).join(" ") || body;
  } catch { /* Plain-text endpoints */ }
  const s = message.slice(0, 4096).toLowerCase().replace(/(\d),(?=\d{3}\b)/g,"$1");
  if (/rate.limit|quota|tokens per min|\btpm\b/.test(s)) return {kind:"quota"} as const;
  if (/max_tokens.{0,100}(?:unsupported|not supported|use).{0,80}max_completion_tokens/.test(s))
    return {kind:"parameter"} as const;
  if (/no endpoints found that support tool|tool use is not enabled|tool calling is disabled|doesn't support (?:tool|function)/.test(s)) return {kind:"tools"} as const;
  if (/(?:tools?|function.call|tool.choice|tool.use).{0,65}(?:unsupported|not supported|not available)|(?:does not support|unsupported|no endpoints found.{0,60})[^.]{0,80}(?:tools?|function.call)/.test(s))
    return {kind:"tools"} as const;
  if (/does not support (?:image|vision)|image input is not supported/.test(s)) return {kind:"vision"} as const;
  if (/incompatible model|model.{0,60}incompatible|not supported (?:for|by) (?:this )?(?:endpoint|chat)|model_not_found|model_decommissioned|model.{0,100}(?:not found|does not exist|decommissioned|no longer (?:available|supported))|does not support (?:chat|completion)|not a chat model|unsupported model/.test(s))
    return {kind:"model"} as const;
  const ctx = smallest(s.match(/(?:maximum|max|supported|model.s)\s+context(?:[_ ](?:window|length|size))?(?:\s+is|:| of|=)?\s*(\d+)/)?.[1],
    s.match(/context[_ ](?:window|length|size)(?: limit)?(?: is|:| of|=)\s*(\d+)/)?.[1]);
  const prompt = smallest(s.match(/(?:messages resulted in|input(?: tokens)?(?: length)?|prompt(?: tokens)?(?: length)?)\s*(?:is|:|=|of)?\s*(\d+)/)?.[1],
    s.match(/(\d+) (?:tokens? (?:in (?:the )?|for ))?(?:messages|input tokens|prompt tokens)/)?.[1]);
  if (ctx || /context_length_exceeded|context window|too (?:many input tokens|long for)|input is too long|prompt is too long/.test(s)) {
    const remaining = ctx ? ctx - Math.max(estimated, prompt ?? 0) : 0;
    return {kind:"context", context:ctx, retry: remaining > 0 && remaining < sent ? remaining : 0} as const;
  }
  const exclusive = s.match(/max[_ ](?:completion[_ ]|output[_ ])?tokens.{0,60}?(?:less than |<\s*)(\d+)/);
  const output = smallest(
    exclusive ? Number(exclusive[1])-1 : undefined,
    s.match(/max[_ ](?:completion[_ ]|output[_ ])?tokens.{0,60}?(?:\[\d+,\s*|maximum allowed value (?:is|of) )(\d+)/)?.[1],
    s.match(/(?:max[_ ](?:completion[_ ]|output[_ ])?tokens|maximum output (?:length|tokens)|output token limit|num_predict)[\s'":]*(?:must be |should be |is |has to be |cannot |can.t )?(?:less than or equal to |at most |no (?:more|greater) than |<=\s*|not exceed |exceed |limited to |of |up to )?(\d+)/)?.[1],
    s.match(/(?:max[_ ](?:completion[_ ]|output[_ ])?tokens|output tokens).{0,100}?(?:maximum(?: allowed)?(?: is| of|:)?|limit(?: is| of|:)?|<=|at most|exceed|up to|between \d+ and)\s*(\d+)/)?.[1],
    s.match(/(?:supports?(?: at most| up to| only)?|maximum of|at most|limited to)\s*(\d+) (?:output|completion) tokens/)?.[1],
    s.match(/(\d+),? the maximum output length/)?.[1]);
  if (output && output < sent) return {kind:"output",output} as const;
  if (/too many tokens|too_many_tokens|max[_ ](?:completion[_ ]|output[_ ])?tokens.{0,60}(?:too (?:large|high)|out of range|exceeds)/.test(s))
    return {kind:"shrink"} as const;
  return {kind:"other"} as const;
}
