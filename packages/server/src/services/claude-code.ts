/**
 * Claude Code integration: settings write/restore, connection test, launcher.
 * Spec aligned with Anthropic gateway docs + FreeLLMAPI setup-claude behavior.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { claudeBackupPath } from "../paths.js";
import { getGatewayKey } from "../security/auth.js";
import { getSetting } from "../db/schema.js";

import { getRoutableModels, isFreeOnly } from "../router/models.js";

// Stock Claude Code sends more than Groq free's 8k TPM before the first turn.
function claudeBudgetEnv(): Record<string, string> {
  const models = getRoutableModels();
  return isFreeOnly() && models.length && models.every(m => m.providerId === "groq")
    ? { CLAUDE_CODE_SIMPLE: "1" } : {};
}

export interface ClaudeSettingsFile {
  env?: Record<string, string>;
  [key: string]: unknown;
}

export function claudeSettingsPath(): string {
  return join(homedir(), ".claude", "settings.json");
}

export function gatewayOrigin(): string {
  const host = getSetting("host") ?? "127.0.0.1";
  const port = getSetting("port") ?? "8787";
  // Claude Code appends /v1/messages itself — bare origin only.
  return `http://${host}:${port}`;
}

export function readClaudeSettings(): ClaudeSettingsFile | null {
  const path = claudeSettingsPath();
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ClaudeSettingsFile;
  } catch {
    return null;
  }
}

export function backupClaudeSettings(): { backedUp: boolean; path: string | null } {
  const src = claudeSettingsPath();
  if (!existsSync(src)) return { backedUp: false, path: null };
  const dest = claudeBackupPath();
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  return { backedUp: true, path: dest };
}

export function restoreClaudeSettings(): { restored: boolean; message: string } {
  const backup = claudeBackupPath();
  if (!existsSync(backup)) {
    return { restored: false, message: "Nessun backup delle impostazioni Claude Code trovato." };
  }
  const dest = claudeSettingsPath();
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(backup, dest);
  return { restored: true, message: `Ripristinato ${dest} dal backup FreeFlow.` };
}

export function setupClaudeCode(opts?: {
  url?: string;
  dryRun?: boolean;
}): {
  dryRun: boolean;
  path: string;
  env: Record<string, string>;
  written: boolean;
  backupPath: string | null;
} {
  const url = opts?.url ?? gatewayOrigin();
  const key = getGatewayKey();
  const env: Record<string, string> = {
    ...claudeBudgetEnv(),
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_AUTH_TOKEN: key,
    // Required for auto-mode behind non-Anthropic gateways (Anthropic docs / FreeLLMAPI).
    CLAUDE_CODE_AUTO_MODE_SERVER: "0",
  };

  const path = claudeSettingsPath();
  if (opts?.dryRun) {
    return { dryRun: true, path, env, written: false, backupPath: null };
  }

  const backup = backupClaudeSettings();
  const existing = readClaudeSettings() ?? {};
  const next: ClaudeSettingsFile = {
    ...existing,
    env: {
      ...(existing.env ?? {}),
      ...env,
    },
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2), "utf8");
  return {
    dryRun: false,
    path,
    env: { ...env, ANTHROPIC_AUTH_TOKEN: "freeflow-[set]" },
    written: true,
    backupPath: backup.path,
  };
}

export async function testClaudeConnection(baseUrl?: string): Promise<{
  ok: boolean;
  status: number;
  latencyMs: number;
  detail: string;
}> {
  const origin = (baseUrl ?? gatewayOrigin()).replace(/\/$/, "");
  const key = getGatewayKey();
  const started = Date.now();
  try {
    const res = await fetch(`${origin}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 1,
        messages: [{ role: "user", content: "ping" }],
      }),
    });
    const latencyMs = Date.now() - started;
    const text = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        detail: text.slice(0, 300),
      };
    }
    return {
      ok: true,
      status: res.status,
      latencyMs,
      detail: "POST /v1/messages accettato",
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export function launchClaudeCode(cwd?: string): {
  started: boolean;
  message: string;
  pid?: number;
} {
  const url = gatewayOrigin();
  const key = getGatewayKey();
  const env = {
    ...process.env,
    ...claudeBudgetEnv(),
    ANTHROPIC_BASE_URL: url,
    ANTHROPIC_AUTH_TOKEN: key,
    CLAUDE_CODE_AUTO_MODE_SERVER: "0",
  };

  // Prefer `claude` on PATH; fall back to npx package.
  const candidates: Array<{ command: string; args: string[]; shell?: boolean }> = [
    { command: "claude", args: [] },
    { command: "npx", args: ["--yes", "@anthropic-ai/claude-code"] },
  ];

  for (const c of candidates) {
    try {
      const child = spawn(c.command, c.args, {
        cwd: cwd ?? process.cwd(),
        env,
        detached: true,
        stdio: "ignore",
        shell: process.platform === "win32",
      });
      child.unref();
      if (child.pid) {
        return {
          started: true,
          message: `Avviato ${c.command} (pid ${child.pid}) con ANTHROPIC_BASE_URL=${url}`,
          pid: child.pid,
        };
      }
    } catch {
      // try next
    }
  }

  return {
    started: false,
    message:
      "Claude Code non trovato. Installalo, poi riprova, oppure avvia manualmente con le variabili mostrate nella dashboard.",
  };
}

export function claudeIntegrationStatus(): {
  settingsPath: string;
  settingsExist: boolean;
  configuredForFreeFlow: boolean;
  baseUrl: string | null;
  autoModeServer: string | null;
  backupExists: boolean;
  gatewayOrigin: string;
} {
  const settings = readClaudeSettings();
  const env = settings?.env ?? {};
  const origin = gatewayOrigin();
  const configured =
    Boolean(env.ANTHROPIC_BASE_URL) &&
    (env.ANTHROPIC_BASE_URL === origin ||
      env.ANTHROPIC_BASE_URL?.includes("127.0.0.1") ||
      env.ANTHROPIC_BASE_URL?.includes("localhost"));

  return {
    settingsPath: claudeSettingsPath(),
    settingsExist: settings != null,
    configuredForFreeFlow: configured,
    baseUrl: env.ANTHROPIC_BASE_URL ?? null,
    autoModeServer: env.CLAUDE_CODE_AUTO_MODE_SERVER ?? null,
    backupExists: existsSync(claudeBackupPath()),
    gatewayOrigin: origin,
  };
}
