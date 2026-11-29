import {
  PROVIDER_DEFINITIONS,
  type ModelInfo,
  type ProviderId,
  type AnthropicModelMap,
  DEFAULT_ANTHROPIC_MODEL_MAP,
} from "@freeflow/shared";
import { getDb, getSetting, setSetting } from "../db/schema.js";
import { decryptSecret } from "../security/crypto.js";
import { listModels } from "../providers/openai-compat.js";
import { classifyClaudeFamily } from "../anthropic/translate.js";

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
    // Not a Claude alias — treat as explicit catalog / provider model id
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
  const def = PROVIDER_DEFINITIONS[providerId];
  if (!def) return false;
  if (!isFreeOnly()) return true;
  return def.supportsFreeOnly;
}

export function modelPassesFreeFilter(providerId: ProviderId, modelId: string, isFree: boolean | null): boolean {
  if (!isFreeOnly()) return true;
  const def = PROVIDER_DEFINITIONS[providerId];
  if (!def?.supportsFreeOnly) return false;
  if (def.freeModelFilter) {
    const re = new RegExp(def.freeModelFilter, "i");
    return re.test(modelId);
  }
  // For providers without a regex filter, trust discovered is_free when known
  if (isFree === false) return false;
  return true;
}

export function upsertModel(model: {
  id: string;
  providerId: ProviderId;
  upstreamId: string;
  displayName: string;
  contextLength: number | null;
  supportsTools: boolean | null;
  isFree: boolean | null;
  priority?: number;
}): void {
  const existing = getDb()
    .prepare("SELECT priority, enabled FROM models WHERE id = ?")
    .get(model.id) as { priority: number; enabled: number } | undefined;

  getDb()
    .prepare(
      `INSERT INTO models (
        id, provider_id, upstream_id, display_name, context_length,
        supports_tools, is_free, priority, enabled, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        upstream_id = excluded.upstream_id,
        display_name = excluded.display_name,
        context_length = excluded.context_length,
        supports_tools = excluded.supports_tools,
        is_free = excluded.is_free,
        last_seen_at = excluded.last_seen_at`,
    )
    .run(
      model.id,
      model.providerId,
      model.upstreamId,
      model.displayName,
      model.contextLength,
      model.supportsTools == null ? null : model.supportsTools ? 1 : 0,
      model.isFree == null ? null : model.isFree ? 1 : 0,
      existing?.priority ?? model.priority ?? 100,
      existing?.enabled ?? 1,
      new Date().toISOString(),
    );
}

export function listStoredModels(): ModelInfo[] {
  const rows = getDb()
    .prepare(
      `SELECT id, provider_id, upstream_id, display_name, context_length,
              supports_tools, is_free, priority, enabled
       FROM models ORDER BY priority ASC, display_name ASC`,
    )
    .all() as Array<{
    id: string;
    provider_id: string;
    upstream_id: string;
    display_name: string;
    context_length: number | null;
    supports_tools: number | null;
    is_free: number | null;
    priority: number;
    enabled: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    providerId: r.provider_id as ProviderId,
    upstreamId: r.upstream_id,
    displayName: r.display_name,
    contextLength: r.context_length,
    supportsTools: r.supports_tools == null ? null : r.supports_tools === 1,
    supportsStreaming: true,
    isFree: r.is_free == null ? null : r.is_free === 1,
    priority: r.priority,
    enabled: r.enabled === 1,
  }));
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

function inferIsFree(providerId: ProviderId, modelId: string): boolean | null {
  const def = PROVIDER_DEFINITIONS[providerId];
  if (!def) return null;
  if (providerId === "openrouter") {
    return /:free$/i.test(modelId) || modelId === "openrouter/free";
  }
  if (def.freeModelFilter) {
    try {
      return new RegExp(def.freeModelFilter, "i").test(modelId);
    } catch {
      return null;
    }
  }
  if (def.supportsFreeOnly) return true;
  return null;
}

function seedProviderModels(providerId: ProviderId): number {
  const def = PROVIDER_DEFINITIONS[providerId];
  if (!def?.seedModels?.length) return 0;
  let count = 0;
  for (const seed of def.seedModels) {
    const isFree = seed.isFree ?? inferIsFree(providerId, seed.id);
    if (!modelPassesFreeFilter(providerId, seed.id, isFree)) continue;
    upsertModel({
      id: `${providerId}/${seed.id}`,
      providerId,
      upstreamId: seed.id,
      displayName: seed.displayName ?? seed.id,
      contextLength: null,
      supportsTools: null,
      isFree,
    });
    count += 1;
  }
  return count;
}

export async function refreshProviderModels(providerId: ProviderId): Promise<number> {
  const def = PROVIDER_DEFINITIONS[providerId];
  if (!def) return 0;
  const key = getProviderKey(providerId);
  if (!key?.enabled) return 0;
  if (!providerAllowsFreeOnly(providerId) && isFreeOnly()) return 0;

  const baseUrl = key.baseUrlOverride || def.baseUrl;
  if (!baseUrl || baseUrl.includes("{ACCOUNT_ID}")) return seedProviderModels(providerId);

  let count = 0;
  if (def.supportsModelList) {
    try {
      const models = await listModels(baseUrl, key.apiKey, def.extraHeaders);
      for (const m of models) {
        const isFree = inferIsFree(providerId, m.id);
        if (!modelPassesFreeFilter(providerId, m.id, isFree)) continue;
        upsertModel({
          id: `${providerId}/${m.id}`,
          providerId,
          upstreamId: m.id,
          displayName: m.id,
          contextLength: null,
          supportsTools: null,
          isFree,
        });
        count += 1;
      }
    } catch {
      // Fall through to seeds — some free sandboxes omit /models.
    }
  }

  if (count === 0) count = seedProviderModels(providerId);
  return count;
}

export function resolveProviderBaseUrl(
  providerId: ProviderId,
  opts?: { accountId?: string; baseUrlOverride?: string | null },
): string {
  const def = PROVIDER_DEFINITIONS[providerId];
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
  const stmt = getDb().prepare("UPDATE models SET priority = ? WHERE id = ?");
  orderedIds.forEach((id, index) => stmt.run(index + 1, id));
}

export function getRoutableModels(opts?: { wantsTools?: boolean }): ModelInfo[] {
  return listStoredModels().filter((m) => {
    if (!m.enabled) return false;
    if (!providerAllowsFreeOnly(m.providerId)) return false;
    if (!modelPassesFreeFilter(m.providerId, m.upstreamId, m.isFree)) return false;
    const key = getProviderKey(m.providerId);
    if (!key?.enabled) return false;
    if (opts?.wantsTools && m.supportsTools === false) return false;
    return true;
  });
}
