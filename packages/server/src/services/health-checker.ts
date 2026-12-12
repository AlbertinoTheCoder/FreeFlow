import { isCoolingDown, setCooldown } from "../router/cooldown.js";
import { pauseForExhaustion } from "../router/availability.js";
import { PROVIDER_DEFINITIONS, getProvider, type ProviderId } from "@freeflow/shared";
import { getDb, getSetting } from "../db/schema.js";
import { getProviderKey, getRoutableModels } from "../router/models.js";
import { listModels, chatCompletion, ProviderHttpError } from "../providers/openai-compat.js";
import { redactSecrets } from "../security/crypto.js";

export interface ProviderHealthRow {
  providerId: string;
  healthy: boolean;
  latencyMs: number | null;
  lastError: string | null;
  lastCheckedAt: string | null;
  consecutiveFailures: number;
}

let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

export function getProviderHealth(providerId?: string): ProviderHealthRow[] {
  if (providerId) {
    const row = getDb()
      .prepare(
        `SELECT provider_id, healthy, latency_ms, last_error, last_checked_at, consecutive_failures
         FROM provider_health WHERE provider_id = ?`,
      )
      .get(providerId) as
      | {
          provider_id: string;
          healthy: number;
          latency_ms: number | null;
          last_error: string | null;
          last_checked_at: string | null;
          consecutive_failures: number;
        }
      | undefined;
    if (!row) {
      return [
        {
          providerId,
          healthy: false,
          latencyMs: null,
          lastError: null,
          lastCheckedAt: null,
          consecutiveFailures: 0,
        },
      ];
    }
    return [mapHealth(row)];
  }

  const rows = getDb()
    .prepare(
      `SELECT provider_id, healthy, latency_ms, last_error, last_checked_at, consecutive_failures
       FROM provider_health ORDER BY provider_id ASC`,
    )
    .all() as Array<{
    provider_id: string;
    healthy: number;
    latency_ms: number | null;
    last_error: string | null;
    last_checked_at: string | null;
    consecutive_failures: number;
  }>;
  return rows.map(mapHealth);
}

function mapHealth(row: {
  provider_id: string;
  healthy: number;
  latency_ms: number | null;
  last_error: string | null;
  last_checked_at: string | null;
  consecutive_failures: number;
}): ProviderHealthRow {
  return {
    providerId: row.provider_id,
    healthy: row.healthy === 1,
    latencyMs: row.latency_ms,
    lastError: row.last_error,
    lastCheckedAt: row.last_checked_at,
    consecutiveFailures: row.consecutive_failures,
  };
}

export function writeHealth(
  providerId: string,
  ok: boolean,
  latencyMs: number,
  error: string | null,
): void {
  const prev = getDb()
    .prepare("SELECT consecutive_failures FROM provider_health WHERE provider_id = ?")
    .get(providerId) as { consecutive_failures: number } | undefined;
  const failures = ok ? 0 : (prev?.consecutive_failures ?? 0) + 1;
  getDb()
    .prepare(
      `INSERT INTO provider_health (
        provider_id, healthy, latency_ms, last_error, last_checked_at, consecutive_failures
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET
        healthy = excluded.healthy,
        latency_ms = excluded.latency_ms,
        last_error = excluded.last_error,
        last_checked_at = excluded.last_checked_at,
        consecutive_failures = excluded.consecutive_failures`,
    )
    .run(
      providerId,
      ok ? 1 : 0,
      latencyMs,
      error ? redactSecrets(error) : null,
      new Date().toISOString(),
      failures,
    );
}

export async function checkProviderHealth(providerId: ProviderId): Promise<ProviderHealthRow> {
  const def = getProvider(providerId) ?? PROVIDER_DEFINITIONS[providerId];
  const key = getProviderKey(providerId);
  if (!def || !key?.enabled) {
    writeHealth(providerId, false, 0, !def ? "Unknown provider" : "Not configured / disabled");
    return getProviderHealth(providerId)[0]!;
  }

  const baseUrl = key.baseUrlOverride || def.baseUrl;
  if (!baseUrl || baseUrl.includes("{ACCOUNT_ID}")) {
    writeHealth(providerId, false, 0, "Base URL incomplete (account id required?)");
    return getProviderHealth(providerId)[0]!;
  }

  const paused=isCoolingDown(providerId,"*");
  if (paused.cooling) {
    // Do not turn a temporary routing pause into a stale health failure.
    return getProviderHealth(providerId)[0]!;
  }
  const started = Date.now();
  let listError: string | null = null;

  if (def.supportsModelList) {
    try {
      await listModels(baseUrl, key.apiKey, def.extraHeaders, 20_000);
      writeHealth(providerId, true, Date.now() - started, null);
      return getProviderHealth(providerId)[0]!;
    } catch (err) {
      if (err instanceof ProviderHttpError && (pauseForExhaustion(providerId,err) || err.status===429)) {
        if (err.status===429) setCooldown(providerId,"*",Date.now()+(err.retryAfterSeconds||60)*1000,"HTTP 429");
        return getProviderHealth(providerId)[0]!;
      }
      listError = err instanceof Error ? err.message : String(err);
    }
  }

  try {
    const seed=getRoutableModels().find(m=>m.providerId===providerId && !isCoolingDown(providerId,m.upstreamId).cooling)?.upstreamId;
    if (!seed) throw new Error("No eligible model for health check");
    await chatCompletion({
      baseUrl,
      apiKey: key.apiKey,
      model: seed,
      messages: [{ role: "user", content: "ping" }],
      timeoutMs: 20_000,
      maxTokens: 1,
      extraHeaders: def.extraHeaders,
    });
    writeHealth(providerId, true, Date.now() - started, null);
    return getProviderHealth(providerId)[0]!;
  } catch (err2) {
    if (err2 instanceof ProviderHttpError) {
      if (pauseForExhaustion(providerId,err2)) return getProviderHealth(providerId)[0]!;
      if (err2.status===429) setCooldown(providerId,"*",Date.now()+(err2.retryAfterSeconds||60)*1000,"HTTP 429");
    }
    const msg = err2 instanceof Error ? err2.message : String(err2);
    writeHealth(
      providerId,
      false,
      Date.now() - started,
      listError ? `${msg} (list: ${listError})` : msg,
    );
    return getProviderHealth(providerId)[0]!;
  }
}

export async function runHealthChecks(opts?: {
  providerIds?: string[];
}): Promise<ProviderHealthRow[]> {
  if (running) return getProviderHealth();
  running = true;
  try {
    const ids =
      opts?.providerIds ??
      (getDb()
        .prepare("SELECT provider_id FROM provider_keys WHERE enabled = 1")
        .all() as Array<{ provider_id: string }>).map((r) => r.provider_id);

    const results: ProviderHealthRow[] = [];
    for (const id of ids) {
      if (id === "custom") continue;
      results.push(await checkProviderHealth(id));
    }
    return results;
  } finally {
    running = false;
  }
}

export function startHealthChecker(): void {
  if (timer) return;
  const minutes = Number(getSetting("health_check_interval_minutes") ?? "5");
  const ms = Math.max(60_000, minutes * 60_000);

  // Initial delayed probe so startup is not blocked
  setTimeout(() => {
    void runHealthChecks().catch(() => undefined);
  }, 8_000);

  timer = setInterval(() => {
    void runHealthChecks().catch(() => undefined);
  }, ms);
  if (typeof timer === "object" && "unref" in timer) timer.unref();
}

export function stopHealthChecker(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
