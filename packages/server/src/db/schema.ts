import { DatabaseSync } from "node:sqlite";
import { dbPath } from "../paths.js";
import {
  DEFAULT_GATEWAY_CONFIG,
  DEFAULT_ANTHROPIC_MODEL_MAP,
  listProviders,
  type ProviderDefinition,
} from "@freeflow/shared";
import { encryptSecret, generateGatewayKey } from "../security/crypto.js";

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  db = new DatabaseSync(dbPath());
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

function columnExists(database: DatabaseSync, table: string, column: string): boolean {
  const rows = database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.some((r) => r.name === column);
}

function ensureColumn(
  database: DatabaseSync,
  table: string,
  column: string,
  ddl: string,
): void {
  if (!columnExists(database, table, column)) {
    database.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

function migrate(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_keys (
      provider_id TEXT PRIMARY KEY,
      encrypted_key TEXT NOT NULL,
      base_url_override TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS models (
      id TEXT PRIMARY KEY,
      provider_id TEXT NOT NULL,
      upstream_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      context_length INTEGER,
      supports_tools INTEGER,
      is_free INTEGER,
      priority INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS cooldowns (
      provider_id TEXT NOT NULL,
      model_key TEXT NOT NULL,
      until_ms INTEGER NOT NULL,
      reason TEXT,
      PRIMARY KEY (provider_id, model_key)
    );

    CREATE TABLE IF NOT EXISTS request_logs (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      surface TEXT NOT NULL,
      model_requested TEXT,
      model_used TEXT,
      provider_id TEXT,
      status TEXT NOT NULL,
      status_code INTEGER,
      latency_ms INTEGER,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      error TEXT,
      streamed INTEGER NOT NULL DEFAULT 0,
      fallback_attempts INTEGER NOT NULL DEFAULT 0,
      session_id TEXT
    );

    CREATE TABLE IF NOT EXISTS token_usage_daily (
      date TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      request_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (date, provider_id)
    );

    CREATE TABLE IF NOT EXISTS sticky_sessions (
      session_key TEXT PRIMARY KEY,
      model_id TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      base_url TEXT NOT NULL,
      auth_header TEXT NOT NULL DEFAULT 'bearer',
      docs_url TEXT,
      key_url TEXT,
      supports_free_only INTEGER NOT NULL DEFAULT 0,
      free_tier_kind TEXT NOT NULL DEFAULT 'paid',
      free_tier_notes TEXT,
      free_model_filter TEXT,
      supports_model_list INTEGER NOT NULL DEFAULT 1,
      allows_anonymous INTEGER NOT NULL DEFAULT 0,
      requires_account_id INTEGER NOT NULL DEFAULT 0,
      retired INTEGER NOT NULL DEFAULT 0,
      coding_priority INTEGER,
      tool_calling TEXT,
      modalities_json TEXT,
      extra_headers_json TEXT,
      default_rate_limits_json TEXT,
      seed_models_json TEXT,
      verified_at TEXT,
      definition_json TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_health (
      provider_id TEXT PRIMARY KEY,
      healthy INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER,
      last_error TEXT,
      last_checked_at TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS route_bounds (
      scope TEXT PRIMARY KEY, bounds TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS model_route_quality (
      scope TEXT PRIMARY KEY, evidence TEXT NOT NULL, updated_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_model_route_quality_updated ON model_route_quality(updated_ms);
    CREATE INDEX IF NOT EXISTS idx_request_logs_created ON request_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_models_provider ON models(provider_id);
  `);

  ensureColumn(database, "models", "free_checked", "free_checked INTEGER NOT NULL DEFAULT 0");
  ensureColumn(database, "models", "supports_vision", "supports_vision INTEGER");
  ensureColumn(database, "models", "max_completion_tokens", "max_completion_tokens INTEGER");
  ensureColumn(database, "models", "rpm", "rpm INTEGER");
  ensureColumn(database, "models", "rpd", "rpd INTEGER");
  ensureColumn(database, "models", "tpm", "tpm INTEGER");
  ensureColumn(database, "models", "tpd", "tpd INTEGER");
  ensureColumn(database, "models", "coding_score", "coding_score INTEGER");
  ensureColumn(database, "models", "free_tier_kind", "free_tier_kind TEXT");
  ensureColumn(database, "models", "retired_at", "retired_at TEXT");
  ensureColumn(database, "models", "capabilities_json", "capabilities_json TEXT");
  ensureColumn(database, "models", "source", "source TEXT");
  ensureColumn(database, "models", "miss_count", "miss_count INTEGER NOT NULL DEFAULT 0");

  ensureDefaultSettings(database);
  seedProvidersTable(database);
}

function seedProvidersTable(database: DatabaseSync): void {
  const upsert = database.prepare(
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
      auth_header = excluded.auth_header,
      docs_url = excluded.docs_url,
      key_url = excluded.key_url,
      supports_free_only = excluded.supports_free_only,
      free_tier_kind = excluded.free_tier_kind,
      free_tier_notes = excluded.free_tier_notes,
      free_model_filter = excluded.free_model_filter,
      supports_model_list = excluded.supports_model_list,
      allows_anonymous = excluded.allows_anonymous,
      requires_account_id = excluded.requires_account_id,
      retired = excluded.retired,
      coding_priority = excluded.coding_priority,
      tool_calling = excluded.tool_calling,
      modalities_json = excluded.modalities_json,
      extra_headers_json = excluded.extra_headers_json,
      default_rate_limits_json = excluded.default_rate_limits_json,
      seed_models_json = excluded.seed_models_json,
      verified_at = excluded.verified_at,
      definition_json = excluded.definition_json,
      updated_at = excluded.updated_at`,
  );

  const now = new Date().toISOString();
  for (const p of listProviders({ includeRetired: true })) {
    upsert.run(
      p.id,
      p.name,
      p.baseUrl,
      p.authHeader,
      p.docsUrl,
      p.keyUrl,
      p.supportsFreeOnly ? 1 : 0,
      p.freeTierKind,
      p.freeTierNotes,
      p.freeModelFilter ?? null,
      p.supportsModelList ? 1 : 0,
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
}

export function loadProviderOverridesFromDb(): Partial<ProviderDefinition>[] {
  const rows = getDb()
    .prepare("SELECT definition_json FROM providers WHERE definition_json IS NOT NULL")
    .all() as Array<{ definition_json: string }>;
  const out: Partial<ProviderDefinition>[] = [];
  for (const row of rows) {
    try {
      out.push(JSON.parse(row.definition_json) as Partial<ProviderDefinition>);
    } catch {
      // skip
    }
  }
  return out;
}

function ensureDefaultSettings(database: DatabaseSync): void {
  const get = database.prepare("SELECT value FROM settings WHERE key = ?");
  const set = database.prepare(
    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
  );

  set.run("host", DEFAULT_GATEWAY_CONFIG.host);
  set.run("port", String(DEFAULT_GATEWAY_CONFIG.port));
  set.run("free_only", DEFAULT_GATEWAY_CONFIG.freeOnly ? "1" : "0");
  set.run("max_fallback_attempts", String(DEFAULT_GATEWAY_CONFIG.maxFallbackAttempts));
  set.run("request_timeout_ms", String(DEFAULT_GATEWAY_CONFIG.requestTimeoutMs));
  set.run("cooldown_default_seconds", String(DEFAULT_GATEWAY_CONFIG.cooldownDefaultSeconds));
  set.run("anthropic_model_map", JSON.stringify(DEFAULT_ANTHROPIC_MODEL_MAP));
  set.run("health_check_interval_minutes", "5");
  set.run("model_retire_miss_threshold", "3");

  if (!get.get("gateway_key_hash")) {
    const key = generateGatewayKey();
    set.run("gateway_key_encrypted", encryptSecret(key));
    // Store a non-secret marker so UI knows a key exists; plaintext only via decrypt.
    set.run("gateway_key_hash", "set");
  }
}

export function getSetting(key: string): string | null {
  const row = getDb().prepare("SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value);
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}
