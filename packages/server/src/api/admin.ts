import { clearProviderPause, providerStatus, pauseForExhaustion } from "../router/availability.js";
import { Hono } from "hono";
import {
  PROVIDER_DEFINITIONS,
  listProviders,
  getProvider,
  providerCountByTier,
  type ProviderId,
  type AnthropicModelMap,
} from "@freeflow/shared";
import { getDb, getSetting, setSetting } from "../db/schema.js";
import { encryptSecret, generateGatewayKey, secretStorageMode } from "../security/crypto.js";
import { getGatewayKey } from "../security/auth.js";
import {
  getAnthropicModelMap,
  getRoutableModels, inferIsFree, modelPassesFreeFilter,
  listStoredModels,
  refreshProviderModels,
  resolveProviderBaseUrl,
  setAnthropicModelMap,
  setModelPriorities,
  upsertModel,
} from "../router/models.js";
import { listActiveCooldowns } from "../router/cooldown.js";
import { ProviderHttpError, listModels } from "../providers/openai-compat.js";
import {
  claudeIntegrationStatus,
  launchClaudeCode,
  setupClaudeCode,
  restoreClaudeSettings,
  testClaudeConnection,
} from "../services/claude-code.js";
import {
  agentsOverview,
  setupAgent,
  restoreAgent,
  testAgent,
  launchAgent,
  type AgentId,
} from "../services/agents.js";
import {
  getProviderHealth,
  runHealthChecks,
  checkProviderHealth,
} from "../services/health-checker.js";
import { syncFreeFlowCatalog } from "../services/catalog-sync.js";

import { automaticPriority, rankModels } from "../router/rank.js";

export const adminRoutes = new Hono();

adminRoutes.get("/overview", (c) => {
  const originalModels=listStoredModels({includeRetired:true});
  const auto=automaticPriority();
  const cooldowns=listActiveCooldowns();
  const routes=getRoutableModels();
  const ranked=rankModels(originalModels,new Set(routes.map(m=>m.id)));
  const rankings=new Map(ranked.map(m=>[m.id,m.ranking]));
  const healthMap = new Map(getProviderHealth().map((h) => [h.providerId, h]));
  const providers = listProviders({ includeRetired: false })
    .map((def) => {
      const row = getDb()
        .prepare("SELECT enabled FROM provider_keys WHERE provider_id = ?")
        .get(def.id) as { enabled: number } | undefined;
      const health = healthMap.get(def.id);
      return {
        id: def.id,
        name: def.name,
        configured: Boolean(row),
        availability:providerStatus(def.id,row?.enabled===1,health?.healthy ?? null,
          routes.filter(m=>m.providerId===def.id).map(m=>m.upstreamId),cooldowns),
        enabled: row ? row.enabled === 1 : false,
        supportsFreeOnly: def.supportsFreeOnly,
        freeTierKind: def.freeTierKind,
        freeTierNotes: def.freeTierNotes,
        docsUrl: def.docsUrl,
        keyUrl: def.keyUrl,
        verifiedIntegration: true,
        allowsAnonymous: Boolean(def.allowsAnonymous),
        requiresAccountId: Boolean(def.requiresAccountId),
        codingPriority: def.codingPriority ?? null,
        toolCalling: def.toolCalling ?? "unknown",
        defaultRateLimits: def.defaultRateLimits ?? null,
        healthy: health?.healthy ?? null,
        lastLatencyMs: health?.latencyMs ?? null,
        lastError: health?.lastError ?? null,
        lastCheckedAt: health?.lastCheckedAt ?? null,
      };
    })
    .sort((a, b) => {
      if (a.supportsFreeOnly !== b.supportsFreeOnly) return a.supportsFreeOnly ? -1 : 1;
      const kindOrder = { permanent: 0, community: 1, trial_credit: 2, paid: 3 } as const;
      const ka = kindOrder[a.freeTierKind] ?? 9;
      const kb = kindOrder[b.freeTierKind] ?? 9;
      if (ka !== kb) return ka - kb;
      return a.name.localeCompare(b.name);
    });

  const recent = getDb()
    .prepare(
      `SELECT id, created_at, model_requested, model_used, provider_id, status_code,
              latency_ms, prompt_tokens, completion_tokens, error, streamed, fallback_attempts
       FROM request_logs ORDER BY created_at DESC LIMIT 50`,
    )
    .all();

  const usage = getDb()
    .prepare(
      `SELECT date, SUM(prompt_tokens) as prompt_tokens, SUM(completion_tokens) as completion_tokens
       FROM token_usage_daily GROUP BY date ORDER BY date DESC LIMIT 30`,
    )
    .all();

  return c.json({
    providers,
    models: auto ? ranked : originalModels.map(m=>({...m,ranking:rankings.get(m.id)})),
    recentRequests: recent,
    tokenUsageDaily: usage,
    cooldowns,
    config: {
      host: getSetting("host"),
      port: Number(getSetting("port")),
      freeOnly: getSetting("free_only") !== "0",
      maxFallbackAttempts: Number(getSetting("max_fallback_attempts")),
      automaticPriority: auto,
    },
    catalog: {
      counts: providerCountByTier(),
      total: listProviders({ includeRetired: true }).length,
      lastSyncAt: getSetting("catalog_last_sync_at"),
    },
    anthropicMap: getAnthropicModelMap(),
    gatewayKeyPreview: maskKey(getGatewayKey()),
    claude: claudeIntegrationStatus(),
    agents: agentsOverview(),
    security: {
      secretStorage: secretStorageMode(),
      bindHost: getSetting("host") ?? "127.0.0.1",
      telemetry: false,
    },
  });
});

function maskKey(key: string): string {
  if (key.length < 12) return "freeflow-***";
  return `${key.slice(0, 12)}…${key.slice(-4)}`;
}

adminRoutes.get("/gateway-key", (c) => {
  // Local dashboard only — server binds to localhost by default.
  return c.json({ key: getGatewayKey() });
});

adminRoutes.post("/gateway-key/rotate", (c) => {
  const key = generateGatewayKey();
  setSetting("gateway_key_encrypted", encryptSecret(key));
  setSetting("gateway_key_hash", "set");
  return c.json({ key });
});

adminRoutes.put("/config", async (c) => {
  const body = await c.req.json<{
    freeOnly?: boolean;
    automaticPriority?: boolean;
    maxFallbackAttempts?: number;
    host?: string;
    port?: number;
  }>();
  if (body.freeOnly != null) setSetting("free_only", body.freeOnly ? "1" : "0");
  if (typeof body.automaticPriority==="boolean") setSetting("automatic_priority",body.automaticPriority?"1":"0");
  if (body.maxFallbackAttempts != null) {
    setSetting("max_fallback_attempts", String(body.maxFallbackAttempts));
  }
  if (body.host) setSetting("host", body.host);
  if (body.port) setSetting("port", String(body.port));
  return c.json({ ok: true });
});

adminRoutes.put("/anthropic-map", async (c) => {
  const body = await c.req.json<Partial<AnthropicModelMap>>();
  return c.json(setAnthropicModelMap(body));
});

adminRoutes.get("/health/providers", (c) => {
  return c.json({ providers: getProviderHealth() });
});

adminRoutes.post("/health/check", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { providerId?: string };
  if (body.providerId) {
    const row = await checkProviderHealth(body.providerId);
    return c.json({ providers: [row] });
  }
  const providers = await runHealthChecks();
  return c.json({ providers });
});

adminRoutes.post("/catalog/sync", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { url?: string };
  if (body.url && /freellmapi/i.test(body.url)) {
    return c.json({ ok: false, error: "FreeLLMAPI catalog URLs are not allowed" }, 400);
  }
  const result = await syncFreeFlowCatalog({ url: body.url });
  return c.json(result, result.ok ? 200 : 502);
});

adminRoutes.put("/provider-keys/:id", async (c) => {
  const id = c.req.param("id") as ProviderId;
  if (!getProvider(id) && !PROVIDER_DEFINITIONS[id]) return c.json({ error: "Unknown provider" }, 404);
  const body = await c.req.json<{
    apiKey?: string;
    baseUrl?: string | null;
    enabled?: boolean;
  }>();

  const existing = getDb()
    .prepare("SELECT encrypted_key, base_url_override, enabled FROM provider_keys WHERE provider_id = ?")
    .get(id) as
    | { encrypted_key: string; base_url_override: string | null; enabled: number }
    | undefined;

  const encrypted =
    body.apiKey && body.apiKey.trim().length > 0
      ? encryptSecret(body.apiKey.trim())
      : existing?.encrypted_key;

  if (!encrypted) return c.json({ error: "apiKey required" }, 400);

  getDb()
    .prepare(
      `INSERT INTO provider_keys (provider_id, encrypted_key, base_url_override, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(provider_id) DO UPDATE SET
         encrypted_key = excluded.encrypted_key,
         base_url_override = excluded.base_url_override,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    )
    .run(
      id,
      encrypted,
      body.baseUrl !== undefined ? body.baseUrl : (existing?.base_url_override ?? null),
      body.enabled === false ? 0 : 1,
      new Date().toISOString(),
    );

  return c.json({ ok: true, providerId: id });
});

adminRoutes.delete("/provider-keys/:id", (c) => {
  const id = c.req.param("id");
  getDb().prepare("DELETE FROM provider_keys WHERE provider_id = ?").run(id);
  return c.json({ ok: true });
});

adminRoutes.post("/providers/:id/refresh-status", (c) => {
  const id=c.req.param("id");
  if (!getDb().prepare("SELECT 1 FROM provider_keys WHERE provider_id=?").get(id)) {
    return c.json({error:"Provider not configured"},404);
  }
  // Manual reset permits the next real request. A model list cannot prove credit availability.
  clearProviderPause(id);
  getDb().prepare("DELETE FROM provider_health WHERE provider_id=?").run(id);
  return c.json({ok:true});
});

adminRoutes.post("/providers/:id/test", async (c) => {
  const id = c.req.param("id") as ProviderId;
  const def = getProvider(id) ?? PROVIDER_DEFINITIONS[id];
  if (!def) return c.json({ ok: false, error: "Unknown provider" }, 404);
  const row = getDb()
    .prepare("SELECT encrypted_key, base_url_override FROM provider_keys WHERE provider_id = ?")
    .get(id) as { encrypted_key: string; base_url_override: string | null } | undefined;
  if (!row) return c.json({ ok: false, error: "No key configured" }, 400);

  const { decryptSecret } = await import("../security/crypto.js");
  const apiKey = decryptSecret(row.encrypted_key);
  const baseUrl = row.base_url_override || def.baseUrl;
  const started = Date.now();
  try {
    const models = await listModels(baseUrl, apiKey, def.extraHeaders, 20_000);
    return c.json({
      ok: true,
      latencyMs: Date.now() - started,
      modelCount: models.length,
      sample: models.slice(0, 5).map((m) => m.id),
    });
  } catch (err) {
    if (err instanceof ProviderHttpError) pauseForExhaustion(id,err);
    return c.json({ok:false,latencyMs:Date.now()-started,error:"Provider model list unavailable. Check provider status."});
  }
});

adminRoutes.post("/models/refresh", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { providerId?: ProviderId };
  const ids = body.providerId
    ? [body.providerId]
    : listProviders().map((p) => p.id);
  const results: Record<string, number | string> = {};
  for (const id of ids) {
    if (id === "custom") continue;
    try {
      results[id] = await refreshProviderModels(id);
    } catch (err) {
      results[id] = err instanceof Error ? err.message : String(err);
    }
  }
  return c.json({ results, models: listStoredModels({ includeRetired: true }) });
});

adminRoutes.put("/models/priority", async (c) => {
  if(automaticPriority())return c.json({error:"Disable automatic priority before moving models"},409);
  const body = await c.req.json<{ orderedIds: string[] }>();
  if(!Array.isArray(body.orderedIds)||body.orderedIds.length>20000||
     body.orderedIds.some(id=>typeof id!=="string"))return c.json({error:"Invalid priority list"},400);
  const current=listStoredModels({includeRetired:true}).map(m=>m.id);
  const next=[...new Set(body.orderedIds.filter(id=>current.includes(id)))];
  const chosen=new Set(next);
  setModelPriorities([...next,...current.filter(id=>!chosen.has(id))]);
  return c.json({ ok:true });
});
adminRoutes.post("/models/auto-sort", (c)=>{
  if(!automaticPriority()){
    const current=listStoredModels({includeRetired:true});
    const ranked=rankModels(current,new Set(getRoutableModels().map(m=>m.id)));
    setModelPriorities(ranked.map(m=>m.id));
  }
  return c.json({ok:true});
});

adminRoutes.get("/logs", (c) => {
  const rows = getDb()
    .prepare(
      `SELECT * FROM request_logs ORDER BY created_at DESC LIMIT 200`,
    )
    .all();
  return c.json({ logs: rows });
});

// ── Claude Code integration ───────────────────────────────────────────────

adminRoutes.get("/claude", (c) => c.json(claudeIntegrationStatus()));

adminRoutes.post("/claude/setup", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { dryRun?: boolean; url?: string };
  return c.json(setupClaudeCode({ dryRun: body.dryRun, url: body.url }));
});

adminRoutes.post("/claude/restore", (c) => c.json(restoreClaudeSettings()));

adminRoutes.post("/claude/test", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { url?: string };
  return c.json(await testClaudeConnection(body.url));
});

adminRoutes.post("/claude/launch", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { cwd?: string };
  return c.json(launchClaudeCode(body.cwd));
});

/** One-shot: save key → validate → discover models → enable routing. */
adminRoutes.post("/providers/:id/connect", async (c) => {
  const id = c.req.param("id") as ProviderId;
  const def = getProvider(id) ?? PROVIDER_DEFINITIONS[id];
  if (!def) return c.json({ ok: false, error: "Unknown provider" }, 404);

  const body = (await c.req.json().catch(() => ({}))) as {
    apiKey?: string;
    baseUrl?: string;
    accountId?: string;
    enabled?: boolean;
  };

  const anonymous = Boolean(def.allowsAnonymous) && !body.apiKey?.trim();
  if (!anonymous && !body.apiKey?.trim() && id !== "custom") {
    return c.json({ ok: false, error: "API key required (or use anonymous mode if supported)" }, 400);
  }

  let baseUrl = "";
  try {
    baseUrl =
      id === "custom"
        ? (body.baseUrl?.trim() || "")
        : resolveProviderBaseUrl(id, {
            accountId: body.accountId,
            baseUrlOverride: body.baseUrl,
          });
  } catch (err) {
    return c.json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }, 400);
  }

  if (!baseUrl) {
    return c.json({ ok: false, error: "Base URL required" }, 400);
  }

  try {
    const u = new URL(baseUrl);
    if (!["http:", "https:"].includes(u.protocol)) {
      return c.json({ ok: false, error: "Only http(s) endpoints allowed" }, 400);
    }
    if (u.protocol === "http:" && !["127.0.0.1", "localhost"].includes(u.hostname)) {
      return c.json(
        { ok: false, error: "Non-local HTTP endpoints are blocked; use HTTPS" },
        400,
      );
    }
  } catch {
    return c.json({ ok: false, error: "Invalid base URL" }, 400);
  }

  const secretToStore = anonymous ? "__anonymous__" : body.apiKey!.trim();
  const storeOverride =
    id === "custom" || def.requiresAccountId || Boolean(body.baseUrl?.trim()) ? baseUrl : null;

  getDb()
    .prepare(
      `INSERT INTO provider_keys (provider_id, encrypted_key, base_url_override, enabled, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(provider_id) DO UPDATE SET
         encrypted_key = excluded.encrypted_key,
         base_url_override = excluded.base_url_override,
         enabled = 1,
         updated_at = excluded.updated_at`,
    )
    .run(id, encryptSecret(secretToStore), storeOverride, new Date().toISOString());

  const started = Date.now();
  try {
    let listed: Awaited<ReturnType<typeof listModels>> = [];
    try {
      listed = await listModels(baseUrl, secretToStore, def.extraHeaders, 25_000);
    } catch (err) {
      if (err instanceof ProviderHttpError) pauseForExhaustion(id,err);
      listed = [];
    }

    let discovered = 0;
    if (id === "custom") {
      for (const m of listed.slice(0, 200)) {
        const isFree=inferIsFree(id,m.id,m);
        if(modelPassesFreeFilter(id,m.id,isFree)) discovered += 1;
        upsertModel({
          id: `custom/${m.id}`,
          providerId: "custom",
          upstreamId: m.id,
          displayName: m.id,
          contextLength: null,
          supportsTools: null,
          isFree,
        });
      }
    } else {
      discovered = await refreshProviderModels(id);
    }

    if (discovered === 0 && listed.length === 0 && !(def.seedModels?.length)) {
      return c.json({
        ok: false,
        latencyMs: Date.now() - started,
        saved: true,
        error: "Connected but no models discovered. Check key / account id / freeOnly filters.",
      });
    }

    return c.json({
      ok: true,
      latencyMs: Date.now() - started,
      modelCount: listed.length || discovered,
      discovered,
      sample: (listed.length ? listed : def.seedModels || []).slice(0, 8).map((m) => m.id),
      anonymous,
      freeOnly: getSetting("free_only") !== "0",
      note:
        getSetting("free_only") !== "0"
          ? "freeOnly is on — only verified free-capable routes will be used."
          : "freeOnly is off — paid models may be routed if present.",
    });
  } catch (err) {
    return c.json({
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
      saved: true,
      note: "Credentials were saved encrypted, but validation/discovery failed.",
    });
  }
});

adminRoutes.get("/agents", (c) => c.json(agentsOverview()));

adminRoutes.post("/agents/:id/setup", async (c) => {
  const id = c.req.param("id") as AgentId;
  const body = (await c.req.json().catch(() => ({}))) as { dryRun?: boolean; cwd?: string };
  return c.json(setupAgent(id, body));
});

adminRoutes.post("/agents/:id/restore", (c) => {
  return c.json(restoreAgent(c.req.param("id") as AgentId));
});

adminRoutes.post("/agents/:id/test", async (c) => {
  return c.json(await testAgent(c.req.param("id") as AgentId));
});

adminRoutes.post("/agents/:id/launch", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { cwd?: string };
  return c.json(launchAgent(c.req.param("id") as AgentId, body));
});
