import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  loadProviderRegistry,
  resetProviderRegistry,
  type ProviderDefinition,
} from "@freeflow/shared";
import { dataDir } from "../paths.js";
import { getDb, setSetting } from "../db/schema.js";

const DEFAULT_CATALOG_URL =
  "https://raw.githubusercontent.com/AlbertinoTheCoder/FreeFlow/main/packages/shared/catalog/providers.json";

export function catalogOverridePath(): string {
  return join(dataDir(), "catalog-override.json");
}

/**
 * Optional sync from FreeFlow's own GitHub catalog (never FreeLLMAPI).
 * Offline / failure → keep bundled seed.
 */
export async function syncFreeFlowCatalog(opts?: {
  url?: string;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  providerCount: number;
  source: string;
  error?: string;
}> {
  const url = opts?.url || process.env.FREEFLOW_CATALOG_URL || DEFAULT_CATALOG_URL;
  const timeoutMs = opts?.timeoutMs ?? 25_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json", "User-Agent": "FreeFlow/0.1" },
    });
    if (!res.ok) {
      return {
        ok: false,
        providerCount: 0,
        source: url,
        error: `HTTP ${res.status}`,
      };
    }
    const body = (await res.json()) as {
      version?: number;
      providers?: ProviderDefinition[];
    };
    if (!Array.isArray(body.providers) || body.providers.length === 0) {
      return { ok: false, providerCount: 0, source: url, error: "Invalid catalog payload" };
    }

    // Never call freellmapi — defensive reject
    if (/freellmapi/i.test(url)) {
      return {
        ok: false,
        providerCount: 0,
        source: url,
        error: "FreeLLMAPI catalog URLs are not allowed",
      };
    }

    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(catalogOverridePath(), JSON.stringify(body, null, 2), "utf8");

    // Persist into SQLite providers table for runtime merge
    const now = new Date().toISOString();
    const upsert = getDb().prepare(
      `INSERT INTO providers (
        id, name, base_url, auth_header, docs_url, key_url, supports_free_only,
        free_tier_kind, free_tier_notes, free_model_filter, supports_model_list,
        allows_anonymous, requires_account_id, retired, coding_priority, tool_calling,
        modalities_json, extra_headers_json, default_rate_limits_json, seed_models_json,
        verified_at, definition_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        base_url = excluded.base_url,
        definition_json = excluded.definition_json,
        free_tier_kind = excluded.free_tier_kind,
        supports_free_only = excluded.supports_free_only,
        updated_at = excluded.updated_at`,
    );

    for (const p of body.providers) {
      if (!p?.id) continue;
      upsert.run(
        p.id,
        p.name ?? p.id,
        (p.baseUrl || "").replace(/\/$/, ""),
        p.authHeader ?? "bearer",
        p.docsUrl ?? "",
        p.keyUrl ?? "",
        p.supportsFreeOnly ? 1 : 0,
        p.freeTierKind ?? "paid",
        p.freeTierNotes ?? "",
        p.freeModelFilter ?? null,
        p.supportsModelList === false ? 0 : 1,
        p.allowsAnonymous ? 1 : 0,
        p.requiresAccountId ? 1 : 0,
        p.retired ? 1 : 0,
        p.codingPriority ?? null,
        p.toolCalling ?? null,
        JSON.stringify(p.modalities ?? ["chat"]),
        p.extraHeaders ? JSON.stringify(p.extraHeaders) : null,
        p.defaultRateLimits ? JSON.stringify(p.defaultRateLimits) : null,
        p.seedModels ? JSON.stringify(p.seedModels) : null,
        p.verifiedAt ?? null,
        JSON.stringify(p),
        now,
      );
    }

    resetProviderRegistry();
    loadProviderRegistry({
      force: true,
      fileOverridePath: catalogOverridePath(),
    });

    setSetting("catalog_last_sync_at", now);
    setSetting("catalog_last_sync_url", url);
    setSetting("catalog_last_sync_count", String(body.providers.length));

    return { ok: true, providerCount: body.providers.length, source: url };
  } catch (err) {
    return {
      ok: false,
      providerCount: 0,
      source: url,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function initRegistryFromDisk(): void {
  const override = existsSync(catalogOverridePath()) ? catalogOverridePath() : null;
  loadProviderRegistry({ force: true, fileOverridePath: override });
}
