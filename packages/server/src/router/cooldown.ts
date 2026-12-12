import { getDb } from "../db/schema.js";

export function setCooldown(
  providerId: string,
  modelKey: string,
  untilMs: number,
  reason: string,
): void {
  getDb()
    .prepare(
      `INSERT INTO cooldowns (provider_id, model_key, until_ms, reason)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(provider_id, model_key) DO UPDATE SET
         until_ms = excluded.until_ms,
         reason = excluded.reason
       WHERE cooldowns.until_ms <= excluded.until_ms`,
    )
    .run(providerId, modelKey, untilMs, reason);
}

export function clearExpiredCooldowns(now = Date.now()): void {
  getDb().prepare("DELETE FROM cooldowns WHERE until_ms <= ?").run(now);
}

export function isCoolingDown(
  providerId: string,
  modelKey: string,
  now = Date.now(),
): { cooling: boolean; untilMs?: number; reason?: string } {
  clearExpiredCooldowns(now);
  const row = getDb()
    .prepare(
      "SELECT until_ms, reason FROM cooldowns WHERE provider_id = ? AND model_key = ?",
    )
    .get(providerId, modelKey) as { until_ms: number; reason: string } | undefined;
  if (!row) return { cooling: false };
  if (row.until_ms <= now) return { cooling: false };
  return { cooling: true, untilMs: row.until_ms, reason: row.reason };
}

export function listActiveCooldowns(now = Date.now()) {
  clearExpiredCooldowns(now);
  return getDb()
    .prepare("SELECT provider_id, model_key, until_ms, reason FROM cooldowns WHERE until_ms > ?")
    .all(now) as Array<{
    provider_id: string;
    model_key: string;
    until_ms: number;
    reason: string;
  }>;
}
