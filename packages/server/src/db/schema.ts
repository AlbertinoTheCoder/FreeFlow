import { DatabaseSync } from "node:sqlite";
import { dbPath } from "../paths.js";
import { DEFAULT_GATEWAY_CONFIG, DEFAULT_ANTHROPIC_MODEL_MAP } from "@freeflow/shared";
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

    CREATE INDEX IF NOT EXISTS idx_request_logs_created ON request_logs(created_at DESC);
  `);

  ensureDefaultSettings(database);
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
