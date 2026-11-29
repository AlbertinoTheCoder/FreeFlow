/**
 * Coding-agent integrations: detect installs, write config, test, launch, restore.
 * Claude Code keeps its dedicated Anthropic Messages implementation.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { dataDir } from "../paths.js";
import { getGatewayKey } from "../security/auth.js";
import { getSetting } from "../db/schema.js";
import {
  setupClaudeCode,
  restoreClaudeSettings,
  testClaudeConnection,
  launchClaudeCode,
  claudeIntegrationStatus,
  gatewayOrigin,
} from "./claude-code.js";

export type AgentId = "claude-code" | "codex" | "gemini-cli" | "opencode" | "cursor";

export interface AgentDescriptor {
  id: AgentId;
  name: string;
  protocol: "anthropic-messages" | "openai-chat" | "openai-responses" | "gemini" | "cursor-custom";
  verified: boolean;
  notes: string;
  installHint: string;
  docsUrl: string;
}

export const AGENT_CATALOG: AgentDescriptor[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    protocol: "anthropic-messages",
    verified: true,
    notes:
      "Uses Anthropic Messages (POST /v1/messages). Point ANTHROPIC_BASE_URL at the bare FreeFlow origin.",
    installHint: "npm i -g @anthropic-ai/claude-code   or install from code.claude.com",
    docsUrl: "https://code.claude.com/docs/en/llm-gateway-connect",
  },
  {
    id: "codex",
    name: "Codex CLI",
    protocol: "openai-responses",
    verified: false,
    notes:
      "OpenAI-compatible /v1 base. Config written when Codex CLI is detected; mark verified only after a live test on your machine.",
    installHint: "Install Codex CLI from OpenAI, then re-scan in FreeFlow.",
    docsUrl: "https://developers.openai.com/codex",
  },
  {
    id: "gemini-cli",
    name: "Gemini CLI",
    protocol: "gemini",
    verified: false,
    notes:
      "Gemini CLI typically uses Google’s API directly. FreeFlow can export env hints; full proxy support depends on CLI flags for custom base URLs.",
    installHint: "Install Google Gemini CLI, then configure a custom OpenAI-compatible endpoint if your build supports it.",
    docsUrl: "https://github.com/google-gemini/gemini-cli",
  },
  {
    id: "opencode",
    name: "OpenCode",
    protocol: "openai-chat",
    verified: false,
    notes:
      "OpenAI-compatible clients can use http://127.0.0.1:<port>/v1 with the FreeFlow key. Verified after a successful connection test.",
    installHint: "Install OpenCode, then use one-click setup to write provider config.",
    docsUrl: "https://github.com/opencode-ai/opencode",
  },
  {
    id: "cursor",
    name: "Cursor",
    protocol: "cursor-custom",
    verified: false,
    notes:
      "Cursor custom model endpoints vary by version. FreeFlow exposes OpenAI-compatible /v1; configure Models → OpenAI-compatible / Override Base URL to the FreeFlow /v1 URL. Not claimed compatible until you confirm in your Cursor build.",
    installHint: "Cursor Settings → Models → add OpenAI-compatible endpoint.",
    docsUrl: "https://docs.cursor.com",
  },
];

function which(cmd: string): string | null {
  try {
    const out = execFileSync(
      process.platform === "win32" ? "where.exe" : "which",
      [cmd],
      { encoding: "utf8", windowsHide: true },
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)[0];
    return out || null;
  } catch {
    return null;
  }
}

function openaiBase(): string {
  return `${gatewayOrigin()}/v1`;
}

function backupPath(agent: AgentId): string {
  return join(dataDir(), `agent-${agent}.backup.json`);
}

export function detectAgents(): Record<
  AgentId,
  { installed: boolean; path: string | null; configured: boolean }
> {
  const claude = claudeIntegrationStatus();
  const codexPath = which("codex");
  const geminiPath = which("gemini");
  const opencodePath = which("opencode");
  const cursorPath =
    which("cursor") ||
    (existsSync(join(homedir(), "AppData", "Local", "Programs", "cursor", "Cursor.exe"))
      ? join(homedir(), "AppData", "Local", "Programs", "cursor", "Cursor.exe")
      : null);

  return {
    "claude-code": {
      installed: Boolean(which("claude")),
      path: which("claude"),
      configured: claude.configuredForFreeFlow,
    },
    codex: {
      installed: Boolean(codexPath),
      path: codexPath,
      configured: (() => {
        const p = join(homedir(), ".codex", "config.toml");
        return existsSync(p) && readFileSync(p, "utf8").includes("freeflow");
      })(),
    },
    "gemini-cli": {
      installed: Boolean(geminiPath),
      path: geminiPath,
      configured: false,
    },
    opencode: {
      installed: Boolean(opencodePath),
      path: opencodePath,
      configured: false,
    },
    cursor: {
      installed: Boolean(cursorPath),
      path: cursorPath,
      configured: false,
    },
  };
}

export function setupAgent(
  agent: AgentId,
  opts?: { cwd?: string; dryRun?: boolean },
): Record<string, unknown> {
  const key = getGatewayKey();
  const origin = gatewayOrigin();
  const base = openaiBase();

  if (agent === "claude-code") {
    return setupClaudeCode({ dryRun: opts?.dryRun, url: origin });
  }

  if (agent === "codex") {
    const path = join(homedir(), ".codex", "config.toml");
    const body = `# Generated by FreeFlow — do not commit secrets
# freeflow
model_provider = "freeflow"
model = "auto"

[model_providers.freeflow]
name = "FreeFlow"
base_url = "${base}"
env_key = "FREEFLOW_API_KEY"
wire_api = "chat"
`;
    if (opts?.dryRun) return { dryRun: true, path, preview: body };
    if (existsSync(path)) {
      mkdirSync(dirname(backupPath(agent)), { recursive: true });
      copyFileSync(path, backupPath(agent));
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body, "utf8");
    // Env file hint (key not written into toml)
    const envPath = join(homedir(), ".codex", ".env");
    writeFileSync(envPath, `FREEFLOW_API_KEY=${key}\n`, "utf8");
    return { written: true, path, envPath, note: "API key stored in ~/.codex/.env (local only)." };
  }

  if (agent === "opencode") {
    const path = join(homedir(), ".opencode", "config.json");
    const config = {
      freeflow: true,
      provider: {
        openai: {
          baseURL: base,
          apiKey: key,
        },
      },
      model: "auto",
    };
    if (opts?.dryRun) {
      return {
        dryRun: true,
        path,
        preview: { ...config, provider: { openai: { baseURL: base, apiKey: "[redacted]" } } },
      };
    }
    if (existsSync(path)) {
      copyFileSync(path, backupPath(agent));
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(config, null, 2), "utf8");
    return { written: true, path };
  }

  if (agent === "gemini-cli") {
    return {
      written: false,
      manual: true,
      instructions: [
        `If your Gemini CLI build supports OpenAI-compatible proxies:`,
        `  base URL: ${base}`,
        `  API key: (FreeFlow gateway key from the dashboard)`,
        `Otherwise Gemini CLI talks to Google directly and cannot use FreeFlow routing.`,
      ],
    };
  }

  if (agent === "cursor") {
    return {
      written: false,
      manual: true,
      instructions: [
        "Cursor → Settings → Models",
        `Add OpenAI-compatible / Override OpenAI Base URL: ${base}`,
        "API Key: FreeFlow gateway key from the dashboard",
        "Model: auto (or a FreeFlow catalog id after refresh)",
        "Confirm in your Cursor version — endpoint support differs by release.",
      ],
    };
  }

  return { error: "Unknown agent" };
}

export function restoreAgent(agent: AgentId): Record<string, unknown> {
  if (agent === "claude-code") return restoreClaudeSettings();
  const backup = backupPath(agent);
  if (!existsSync(backup)) {
    return { restored: false, message: "No backup found for this agent." };
  }
  const targets: Partial<Record<AgentId, string>> = {
    codex: join(homedir(), ".codex", "config.toml"),
    opencode: join(homedir(), ".opencode", "config.json"),
  };
  const dest = targets[agent];
  if (!dest) return { restored: false, message: "Restore not applicable." };
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(backup, dest);
  return { restored: true, path: dest };
}

export async function testAgent(agent: AgentId): Promise<Record<string, unknown>> {
  if (agent === "claude-code") return testClaudeConnection();

  const key = getGatewayKey();
  const started = Date.now();
  try {
    const res = await fetch(`${openaiBase()}/models`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return { ok: false, status: res.status, latencyMs, detail: (await res.text()).slice(0, 200) };
    }
    return {
      ok: true,
      status: res.status,
      latencyMs,
      detail: `OpenAI-compatible /v1/models OK for ${agent}`,
      verifiedLive: true,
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

export function launchAgent(
  agent: AgentId,
  opts?: { cwd?: string },
): Record<string, unknown> {
  if (agent === "claude-code") return launchClaudeCode(opts?.cwd);

  const detection = detectAgents()[agent];
  if (!detection.installed || !detection.path) {
    return {
      started: false,
      message: `${agent} not found on PATH. Install it first.`,
    };
  }

  const key = getGatewayKey();
  const env = {
    ...process.env,
    OPENAI_BASE_URL: openaiBase(),
    OPENAI_API_KEY: key,
    FREEFLOW_API_KEY: key,
    ANTHROPIC_BASE_URL: gatewayOrigin(),
    ANTHROPIC_AUTH_TOKEN: key,
  };

  try {
    const child = spawn(detection.path, [], {
      cwd: opts?.cwd ?? process.cwd(),
      env,
      detached: true,
      stdio: "ignore",
      shell: process.platform === "win32",
    });
    child.unref();
    return {
      started: Boolean(child.pid),
      pid: child.pid,
      message: `Launched ${agent}`,
    };
  } catch (err) {
    return {
      started: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export function agentsOverview() {
  return {
    catalog: AGENT_CATALOG,
    detection: detectAgents(),
    gatewayOrigin: gatewayOrigin(),
    openaiBase: openaiBase(),
    freeOnly: getSetting("free_only") !== "0",
  };
}
