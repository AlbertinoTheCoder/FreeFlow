import { pauseForExhaustion } from "./availability.js";
import { metadata } from "./limits.js";
import {
  PROVIDER_DEFINITIONS,
  getProvider,
  findModelHint,
  isFreeOnlyTierKind,
  type ModelInfo,
  type ProviderId,
  type AnthropicModelMap,
  type FreeTierKind,
  DEFAULT_ANTHROPIC_MODEL_MAP,
} from "@freeflow/shared";
import { getDb, getSetting, setSetting } from "../db/schema.js";
import { decryptSecret } from "../security/crypto.js";
import { listModels, ProviderHttpError } from "../providers/openai-compat.js";
import { classifyClaudeFamily } from "../anthropic/translate.js";

const CODING_ID_RE =
  /(?:code|coder|codestral|gpt-oss|qwen.*coder|glm|gemini.*flash|llama.*instruct|nemotron|deepseek|command|solar|devstral|starcoder)/i;

export function getAnthropicModelMap(): AnthropicModelMap {
  const raw = getSetting("anthropic_model_map");
  if (!raw) return { ...DEFAULT_ANTHROPIC_MODEL_MAP };
  try {
    return { ...DEFAULT_ANTHROPIC_MODEL_MAP, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_ANTHROPIC_MODEL_MAP };
  }
}

export function setAnthropicModelMap(map: Partial<AnthropicModelMap>): AnthropicModelMap {
  const next = { ...getAnthropicModelMap(), ...map };
  setSetting("anthropic_model_map", JSON.stringify(next));
  return next;
}

export function resolveAnthropicModel(requested: string | undefined): {
  family: ReturnType<typeof classifyClaudeFamily>;
  target: string;
  pinned: boolean;
} {
  const family = classifyClaudeFamily(requested);
  if (family === null) {
    return { family: null, target: requested?.trim() || "auto", pinned: Boolean(requested?.trim()) };
  }
  const map = getAnthropicModelMap();
  const target = map[family] || "auto";
  return {
    family,
    target,
    pinned: target !== "auto" && !target.startsWith("auto:"),
  };
}

export function isFreeOnly(): boolean {
  return getSetting("free_only") !== "0";
}

export function providerAllowsFreeOnly(providerId: ProviderId): boolean {
  const def = getProvider(providerId) ?? PROVIDER_DEFINITIONS[providerId];
  if (!def || def.retired) return false;
  if (!isFreeOnly()) return true;
  if (!def.supportsFreeOnly) return false;
  return isFreeOnlyTierKind(def.freeTierKind);
}

export function modelPassesFreeFilter(
  providerId: ProviderId,
  modelId: string,
  isFree: boolean | null,
): boolean {
  if (!isFreeOnly()) return true;
  const def = getProvider(providerId) ?? PROVIDER_DEFINITIONS[providerId];
  if (!def?.supportsFreeOnly || !isFreeOnlyTierKind(def.freeTierKind)) return false;
  if (isFree !== true) return false;
  if (def.freeModelFilter) {
    const re = new RegExp(def.freeModelFilter, "i");
    return re.test(modelId);
  }
  return true;
}

export function computeCodingScore(opts: {
  modelId: string;
  contextLength: number | null;
  supportsTools: boolean | null;
  hintScore?: number | null;
}): number {
  if (opts.hintScore != null && Number.isFinite(opts.hintScore)) {
    return Math.max(0, Math.min(100, Math.round(opts.hintScore)));
  }
  let score = 40;
  if (opts.supportsTools === true) score += 25;
  else if (opts.supportsTools == null) score += 5;
  const ctx = opts.contextLength ?? 0;
  if (ctx >= 128_000) score += 20;
  else if (ctx >= 32_000) score += 15;
  else if (ctx >= 8_000) score += 5;
  if (CODING_ID_RE.test(opts.modelId)) score += 15;
  return Math.max(0, Math.min(100, score));
}

export function upsertModel(model: {
  maxCompletionTokens?: number | null;
  id: string;
  providerId: ProviderId;
  upstreamId: string;
  displayName: string;
  contextLength: number | null;
  supportsTools: boolean | null;
  supportsVision?: boolean | null;
  isFree: boolean | null;
  priority?: number;
  codingScore?: number | null;
  freeTierKind?: FreeTierKind | null;
  rpm?: number | null;
  rpd?: number | null;
  tpm?: number | null;
  tpd?: number | null;
  source?: "seed" | "upstream" | "catalog";
  clearRetired?: boolean;
}): void {
  const existing = getDb()
    .prepare(
      "SELECT priority, enabled, coding_score, retired_at FROM models WHERE id = ?",
    )
    .get(model.id) as
    | { priority: number; enabled: number; coding_score: number | null; retired_at: string | null }
    | undefined;

  const codingScore =
    model.codingScore ??
    existing?.coding_score ??
    computeCodingScore({
      modelId: model.upstreamId,
      contextLength: model.contextLength,
      supportsTools: model.supportsTools,
    });

  // Boost priority (lower number = earlier) for strong coding models when first inserted
  let priority = existing?.priority ?? model.priority ?? 100;
  if (existing == null && codingScore >= 80) {
    priority = Math.min(priority, 40);
  }

  getDb()
    .prepare(
      `INSERT INTO models (
        id, provider_id, upstream_id, display_name, context_length, max_completion_tokens,
        supports_tools, supports_vision, is_free, priority, enabled, last_seen_at,
        coding_score, free_tier_kind, rpm, rpd, tpm, tpd, source, miss_count, retired_at, free_checked
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1)
      ON CONFLICT(id) DO UPDATE SET
        upstream_id = excluded.upstream_id,
        display_name = excluded.display_name,
        max_completion_tokens = COALESCE(excluded.max_completion_tokens, models.max_completion_tokens),
        context_length = COALESCE(excluded.context_length, models.context_length),
        supports_tools = COALESCE(excluded.supports_tools, models.supports_tools),
        supports_vision = COALESCE(excluded.supports_vision, models.supports_vision),
        is_free = excluded.is_free,
        free_checked = 1,
        last_seen_at = excluded.last_seen_at,
        coding_score = excluded.coding_score,
        free_tier_kind = COALESCE(excluded.free_tier_kind, models.free_tier_kind),
        rpm = COALESCE(excluded.rpm, models.rpm),
        rpd = COALESCE(excluded.rpd, models.rpd),
        tpm = COALESCE(excluded.tpm, models.tpm),
        tpd = COALESCE(excluded.tpd, models.tpd),
        source = COALESCE(excluded.source, models.source),
        miss_count = 0,
        retired_at = CASE WHEN ? = 1 THEN NULL ELSE models.retired_at END`,
    )
    .run(
      model.id,
      model.providerId,
      model.upstreamId,
      model.displayName,
      model.contextLength, model.maxCompletionTokens ?? null,
      model.supportsTools == null ? null : model.supportsTools ? 1 : 0,
      model.supportsVision == null ? null : model.supportsVision ? 1 : 0,
      model.isFree == null ? null : model.isFree ? 1 : 0,
      priority,
      existing?.enabled ?? 1,
      new Date().toISOString(),
      codingScore,
      model.freeTierKind ?? null,
      model.rpm ?? null,
      model.rpd ?? null,
      model.tpm ?? null,
      model.tpd ?? null,
      model.source ?? null,
      model.clearRetired === false ? 0 : 1,
    );
}

function mapModelRow(r: {
  id: string;
  provider_id: string;
  upstream_id: string;
  display_name: string;
  max_completion_tokens: number | null;
  context_length: number | null;
  supports_tools: number | null;
  supports_vision: number | null;
  free_checked: number;
  is_free: number | null;
  priority: number;
  enabled: number;
  coding_score: number | null;
  free_tier_kind: string | null;
  rpm: number | null;
  rpd: number | null;
  tpm: number | null;
  tpd: number | null;
  retired_at: string | null;
  last_seen_at: string | null;
  source: string | null;
}): ModelInfo {
  const rateLimits =
    r.rpm != null || r.rpd != null || r.tpm != null || r.tpd != null
      ? {
          rpm: r.rpm ?? undefined,
          rpd: r.rpd ?? undefined,
          tpm: r.tpm ?? undefined,
          tpd: r.tpd ?? undefined,
        }
      : null;

  return {
    id: r.id,
    providerId: r.provider_id as ProviderId,
    upstreamId: r.upstream_id,
    displayName: r.display_name,
    contextLength: r.context_length,
    maxCompletionTokens: r.max_completion_tokens,
    supportsTools: r.supports_tools == null ? null : r.supports_tools === 1,
    supportsVision: r.supports_vision == null ? null : r.supports_vision === 1,
    supportsStreaming: true,
    isFree: r.is_free === 0 ? false : r.free_checked ? (r.is_free === 1 ? true : null)
      : inferIsFree(r.provider_id, r.upstream_id),
    priority: r.priority,
    enabled: r.enabled === 1,
    codingScore: r.coding_score,
    freeTierKind: (r.free_tier_kind as FreeTierKind | null) ?? null,
    rateLimits,
    retiredAt: r.retired_at,
    lastSeenAt: r.last_seen_at,
    source: (r.source as ModelInfo["source"]) ?? null,
  };
}

export function listStoredModels(opts?: { includeRetired?: boolean }): ModelInfo[] {
  const rows = getDb()
    .prepare(
      `SELECT id, provider_id, upstream_id, display_name, context_length, max_completion_tokens,
              supports_tools, supports_vision, is_free, free_checked, priority, enabled,
              coding_score, free_tier_kind, rpm, rpd, tpm, tpd,
              retired_at, last_seen_at, source
       FROM models ORDER BY priority ASC, coding_score DESC, display_name ASC`,
    )
    .all() as Array<Parameters<typeof mapModelRow>[0]>;

  return rows
    .map(mapModelRow)
    .filter((m) => (opts?.includeRetired ? true : !m.retiredAt));
}

export function getProviderKey(providerId: string): {
  apiKey: string;
  baseUrlOverride: string | null;
  enabled: boolean;
} | null {
  const row = getDb()
    .prepare(
      "SELECT encrypted_key, base_url_override, enabled FROM provider_keys WHERE provider_id = ?",
    )
    .get(providerId) as
    | { encrypted_key: string; base_url_override: string | null; enabled: number }
    | undefined;
  if (!row) return null;
  return {
    apiKey: decryptSecret(row.encrypted_key),
    baseUrlOverride: row.base_url_override,
    enabled: row.enabled === 1,
  };
}

export function isLocalOllama(url?:string|null) {
  return !!url && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):11434(?:\/|$)/i.test(url);
}

export function inferIsFree(providerId: ProviderId, modelId: string, meta:Record<string,unknown>={}): boolean | null {
  const price = meta.pricing as Record<string,unknown> | undefined;
  const rates = [price?.prompt,price?.completion,price?.request,price?.image,meta.price];
  if (meta.is_free === false || meta.isFree === false || meta.paid === true || meta.free === false ||
      meta.requires_payment === true || rates.some(v=>Number(v)>0) || /(?:^|[-:/])(paid|premium|cloud)$/i.test(modelId)) return false;
  if (meta.is_free === true || meta.isFree === true || meta.free === true ||
      (price && [price.prompt,price.completion].every(v=>v!=null && String(v).trim()!=="" && Number(v)===0))) return true;
  const def = getProvider(providerId) ?? PROVIDER_DEFINITIONS[providerId];
  if (!def) return null;
  if (providerId === "openrouter" || providerId === "kilo") {
    return /:free$/i.test(modelId) || modelId === "openrouter/free" || modelId === "kilo-auto/free";
  }
  if (def.freeModelFilter) {
    try {
      return new RegExp(def.freeModelFilter, "i").test(modelId);
    } catch {
      return null;
    }
  }
  if (providerId==="groq" && /^(openai\/gpt-oss-(120|20)b|qwen\/qwen3\.8-27b|allam-2-7b)$/.test(modelId)) return true;
  const seed=def.seedModels?.find(m=>m.id===modelId);
  if (seed?.isFree!=null) return seed.isFree;
  // A free-capable account alone is not evidence that every listed model is free.
  if (providerId==="custom" && isLocalOllama(getProviderKey(providerId)?.baseUrlOverride)) return true;
  return null;
}

function enrichFromHint(
  providerId: ProviderId,
  modelId: string,
  base: {
    contextLength: number | null;
    supportsTools: boolean | null;
    supportsVision: boolean | null;
    codingScore: number | null;
    rpm: number | null;
    rpd: number | null;
    tpm: number | null;
    tpd: number | null;
  },
) {
  const hint = findModelHint(providerId, modelId) ?? findModelHint(providerId, "*");
  if (!hint) return base;
  return {
    contextLength: base.contextLength ?? hint.contextLength ?? null,
    supportsTools: base.supportsTools ?? hint.supportsTools ?? null,
    supportsVision: base.supportsVision ?? hint.supportsVision ?? null,
    codingScore:
      base.codingScore ??
      (hint.codingScore != null
        ? computeCodingScore({
            modelId,
            contextLength: base.contextLength ?? hint.contextLength ?? null,
            supportsTools: base.supportsTools ?? hint.supportsTools ?? null,
            hintScore: hint.codingScore,
          })
        : null),
    rpm: base.rpm ?? hint.rpm ?? null,
    rpd: base.rpd ?? hint.rpd ?? null,
    tpm: base.tpm ?? hint.tpm ?? null,
    tpd: base.tpd ?? hint.tpd ?? null,
  };
}

function seedProviderModels(providerId: ProviderId): number {
  const def = getProvider(providerId) ?? PROVIDER_DEFINITIONS[providerId];
  if (!def?.seedModels?.length) return 0;
  let count = 0;
  for (const seed of def.seedModels) {
    const existing = getDb().prepare("SELECT is_free FROM models WHERE provider_id=? AND upstream_id=?").get(providerId,seed.id);
    if (existing?.is_free===0) continue;
    const isFree = seed.isFree ?? inferIsFree(providerId, seed.id);
    if (!modelPassesFreeFilter(providerId, seed.id, isFree)) continue;
    const enriched = enrichFromHint(providerId, seed.id, {
      contextLength: seed.contextLength ?? null,
      supportsTools: seed.supportsTools ?? null,
      supportsVision: seed.supportsVision ?? null,
      codingScore: null,
      rpm: def.defaultRateLimits?.rpm ?? null,
      rpd: def.defaultRateLimits?.rpd ?? null,
      tpm: def.defaultRateLimits?.tpm ?? null,
      tpd: def.defaultRateLimits?.tpd ?? null,
    });
    upsertModel({
      id: `${providerId}/${seed.id}`,
      providerId,
      upstreamId: seed.id,
      displayName: seed.displayName ?? seed.id,
      contextLength: enriched.contextLength,
      supportsTools: enriched.supportsTools,
      supportsVision: enriched.supportsVision,
      isFree,
      codingScore: computeCodingScore({
        modelId: seed.id,
        contextLength: enriched.contextLength,
        supportsTools: enriched.supportsTools,
        hintScore: enriched.codingScore,
      }),
      freeTierKind: def.freeTierKind,
      rpm: enriched.rpm,
      rpd: enriched.rpd,
      tpm: enriched.tpm,
      tpd: enriched.tpd,
      source: "seed",
    });
    count += 1;
  }
  return count;
}

/** Mark models not seen in this refresh; retire after N consecutive misses. */
export function applyModelRetirement(providerId: ProviderId, seenUpstreamIds: Set<string>): number {
  const threshold = Number(getSetting("model_retire_miss_threshold") ?? "3");
  const rows = getDb()
    .prepare(
      `SELECT id, upstream_id, miss_count, retired_at FROM models
       WHERE provider_id = ? AND (source IN ('seed', 'upstream', 'catalog') OR source IS NULL)`,
    )
    .all(providerId) as Array<{
    id: string;
    upstream_id: string;
    miss_count: number;
    retired_at: string | null;
  }>;

  let retired = 0;
  const bump = getDb().prepare(
    `UPDATE models SET miss_count = miss_count + 1 WHERE id = ?`,
  );
  const retire = getDb().prepare(
    `UPDATE models SET retired_at = ?, enabled = 0 WHERE id = ?`,
  );

  for (const row of rows) {
    if (seenUpstreamIds.has(row.upstream_id)) continue;
    if (row.retired_at) continue;
    bump.run(row.id);
    const next = (row.miss_count ?? 0) + 1;
    if (next >= threshold) {
      retire.run(new Date().toISOString(), row.id);
      retired += 1;
    }
  }
  return retired;
}

export function markModelRetiredByError(providerId: ProviderId, upstreamId: string, reason: string): void {
  const id = `${providerId}/${upstreamId}`;
  getDb()
    .prepare(
      `UPDATE models SET retired_at = ?, enabled = 0, capabilities_json = ?
       WHERE id = ? OR (provider_id = ? AND upstream_id = ?)`,
    )
    .run(
      new Date().toISOString(),
      JSON.stringify({ retireReason: reason }),
      id,
      providerId,
      upstreamId,
    );
}

function extractUpstreamMeta(m: { id: string; [k: string]: unknown }): {
  contextLength: number | null;
  supportsTools: boolean | null;
  supportsVision: boolean | null;
} {
  const ctx = metadata(m).context ?? null;
  let supportsTools: boolean | null = null;
  let supportsVision: boolean | null = null;
  if (Array.isArray(m.supported_parameters) && m.supported_parameters.length) {
    supportsTools = m.supported_parameters.includes("tools");
  }
  if (Array.isArray(m.capabilities) && m.capabilities.length) supportsTools = m.capabilities.includes("tools");
  if (typeof m.supports_tools === "boolean") supportsTools = m.supports_tools;
  if (typeof m.supports_vision === "boolean") supportsVision = m.supports_vision;
  if (m.architecture && typeof m.architecture === "object") {
    const arch = m.architecture as Record<string, unknown>;
    if (Array.isArray(arch.input_modalities)) {
      supportsVision = arch.input_modalities.includes("image");
    }
  }
  if (m.capabilities && typeof m.capabilities === "object") {
    const cap = m.capabilities as Record<string, unknown>;
    if (typeof cap.tools === "boolean") supportsTools = cap.tools;
    if (typeof cap.vision === "boolean") supportsVision = cap.vision;
  }
  return { contextLength: ctx, supportsTools, supportsVision };
}

export async function refreshProviderModels(providerId: ProviderId): Promise<number> {
  const def = getProvider(providerId) ?? PROVIDER_DEFINITIONS[providerId];
  if (!def || def.retired) return 0;
  const key = getProviderKey(providerId);
  if (!key?.enabled) return 0;
  if (!providerAllowsFreeOnly(providerId) && isFreeOnly()) return 0;

  const baseUrl = key.baseUrlOverride || def.baseUrl;
  if (!baseUrl || baseUrl.includes("{ACCOUNT_ID}")) return seedProviderModels(providerId);

  let count = 0;
  const seen = new Set<string>();
  if (def.supportsModelList) {
    try {
      const models = await listModels(baseUrl, key.apiKey, def.extraHeaders);
      for (const m of models) {
        const arch = m.architecture as { output_modalities?: string[] } | undefined;
        const capabilities = m.capabilities as { chat?: boolean } | undefined;
        if ((Array.isArray(m.capabilities) && m.capabilities.includes("embedding") && !m.capabilities.includes("completion")) ||
            m.active === false || m.supports_chat === false || capabilities?.chat === false ||
            (Array.isArray(arch?.output_modalities) && !arch.output_modalities.includes("text"))) {
          markModelRetiredByError(providerId, m.id, "Not available for chat");
          continue;
        }
        const isFree = inferIsFree(providerId, m.id, m);
        if (!modelPassesFreeFilter(providerId, m.id, isFree)) {
          getDb().prepare("UPDATE models SET is_free=?,free_checked=1 WHERE provider_id=? AND upstream_id=?")
            .run(isFree===false ? 0 : null,providerId,m.id);
          seen.add(m.id);
          continue;
        }
        const meta = extractUpstreamMeta(m as { id: string; [k: string]: unknown });
        const enriched = enrichFromHint(providerId, m.id, {
          contextLength: meta.contextLength,
          supportsTools: meta.supportsTools,
          supportsVision: meta.supportsVision,
          codingScore: null,
          rpm: def.defaultRateLimits?.rpm ?? null,
          rpd: def.defaultRateLimits?.rpd ?? null,
          tpm: def.defaultRateLimits?.tpm ?? null,
          tpd: def.defaultRateLimits?.tpd ?? null,
        });
        upsertModel({
          id: `${providerId}/${m.id}`,
          providerId,
          upstreamId: m.id,
          displayName: m.id,
          maxCompletionTokens: metadata(m).output,
          contextLength: enriched.contextLength,
          supportsTools: enriched.supportsTools,
          supportsVision: enriched.supportsVision,
          isFree,
          codingScore: computeCodingScore({
            modelId: m.id,
            contextLength: enriched.contextLength,
            supportsTools: enriched.supportsTools,
            hintScore: enriched.codingScore,
          }),
          freeTierKind: def.freeTierKind,
          rpm: enriched.rpm,
          rpd: enriched.rpd,
          tpm: enriched.tpm,
          tpd: enriched.tpd,
          source: "upstream",
        });
        seen.add(m.id);
        count += 1;
      }
      if (seen.size > 0) applyModelRetirement(providerId, seen);
    } catch (err) {
      if (err instanceof ProviderHttpError) pauseForExhaustion(providerId,err);
      const msg = err instanceof Error ? err.message : String(err);
      if (/\b(404|410|EOL|retired|no longer available)\b/i.test(msg)) {
        // Provider-level catalog failure — do not mass-retire; fall through to seeds.
      }
    }
  }

  if (count === 0 && !seen.size) count = seedProviderModels(providerId);
  return count;
}

export function resolveProviderBaseUrl(
  providerId: ProviderId,
  opts?: { accountId?: string; baseUrlOverride?: string | null },
): string {
  const def = getProvider(providerId) ?? PROVIDER_DEFINITIONS[providerId];
  if (!def) return "";
  if (opts?.baseUrlOverride?.trim()) return opts.baseUrlOverride.trim().replace(/\/$/, "");
  let url = def.baseUrl;
  if (def.requiresAccountId) {
    const accountId = opts?.accountId?.trim();
    if (!accountId) throw new Error("Cloudflare Workers AI requires your Account ID");
    url = url.replace("{ACCOUNT_ID}", accountId);
  }
  return url.replace(/\/$/, "");
}

export function setModelPriorities(orderedIds: string[]): void {
  const db=getDb(),stmt=db.prepare("UPDATE models SET priority = ? WHERE id = ?");
  db.exec("BEGIN");
  try{
    orderedIds.forEach((id, index) => stmt.run(index + 1, id));
    db.exec("COMMIT");
  }catch(error){db.exec("ROLLBACK");throw error;}
}

// Apply at read time too, so existing databases cannot route stale speech/safety entries.
const nonChat = /(?:^|[-:_.\/])base$|whisper|transcri|embed|rerank|moderation|guard|orpheus|speech|audio|(?:^|[-/_.])(tts|stt|asr|ocr|bge|clip|flux|dall-e|imagen|image-gen|video)(?:$|[-/_.])/i;

export function getRoutableModels(opts?: { wantsTools?: boolean }): ModelInfo[] {
  return listStoredModels().map(m => {
    if (m.providerId !== "groq") return m;
    const oss = /^openai\/gpt-oss-(120|20)b$/.test(m.upstreamId);
    const qwen = m.upstreamId === "qwen/qwen3.8-27b";
    if (oss || qwen) return { ...m, supportsTools: true, contextLength: m.contextLength ?? 131072,
      maxCompletionTokens: m.maxCompletionTokens ?? (oss ? 65536 : 16384) };
    if (/^(allam-|groq\/compound)/.test(m.upstreamId)) return { ...m, supportsTools: false };
    return m;
  }).filter((m) => {
    if (nonChat.test(m.upstreamId)) return false;
    if (!m.enabled || m.retiredAt) return false;
    if (isFreeOnly() && (m.freeTierKind==="paid" || m.freeTierKind==="trial_credit")) return false;
    if (!providerAllowsFreeOnly(m.providerId)) return false;
    if (!modelPassesFreeFilter(m.providerId, m.upstreamId, m.isFree)) return false;
    const key = getProviderKey(m.providerId);
    if (!key?.enabled) return false;
    if (isFreeOnly() && isLocalOllama(key.baseUrlOverride) && (m.providerId!=="custom" || /(?:-cloud|:cloud)$/i.test(m.upstreamId))) return false;
    if (opts?.wantsTools && m.supportsTools === false) return false;
    return true;
  });
}
