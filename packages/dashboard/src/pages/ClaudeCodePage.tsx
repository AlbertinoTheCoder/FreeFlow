import { useState } from "react";
import { api, type Overview } from "../lib/api";

export function ClaudeCodePage({
  overview,
  onRefresh,
}: {
  overview: Overview | null;
  onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState<string>("");
  const [key, setKey] = useState<string | null>(null);
  const claude = overview?.claude;

  async function run(label: string, fn: () => Promise<unknown>) {
    setBusy(label);
    try {
      const result = await fn();
      setLog(JSON.stringify(result, null, 2));
      await onRefresh();
    } catch (err) {
      setLog(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const origin = claude?.gatewayOrigin ?? "http://127.0.0.1:8787";
  const manual = `$env:ANTHROPIC_BASE_URL = "${origin}"
$env:ANTHROPIC_AUTH_TOKEN = "${key ?? "<freeflow-key>"}"
$env:CLAUDE_CODE_AUTO_MODE_SERVER = "0"
claude`;

  return (
    <section>
      <h1>Claude Code</h1>
      <p className="lead">
        FreeFlow speaks Anthropic Messages (<code className="mono">POST /v1/messages</code>).
        Point Claude Code at the bare origin — it appends <code className="mono">/v1/messages</code> itself.
        Compatibility is only claimed after a real connection test succeeds.
      </p>

      <div className="grid cols-2">
        <div className="panel">
          <h2>Status</h2>
          <div className="stack">
            <div className="row">
              <span
                className={`badge dot ${claude?.configuredForFreeFlow ? "ok" : "warn"}`}
              >
                {claude?.configuredForFreeFlow ? "Configured for FreeFlow" : "Not configured"}
              </span>
              <span className={`badge dot ${claude?.backupExists ? "ok" : ""}`}>
                {claude?.backupExists ? "Backup available" : "No backup yet"}
              </span>
            </div>
            <div className="mono muted">settings: {claude?.settingsPath ?? "—"}</div>
            <div className="mono muted">base URL: {claude?.baseUrl ?? "—"}</div>
            <div className="mono muted">
              AUTO_MODE_SERVER: {claude?.autoModeServer ?? "—"} (need 0 behind this gateway)
            </div>
            <div className="mono muted">gateway: {origin}</div>
          </div>
        </div>

        <div className="panel">
          <h2>Actions</h2>
          <div className="row">
            <button
              className="btn primary"
              disabled={!!busy}
              onClick={() =>
                run("setup", () => api("/api/claude/setup", { method: "POST", body: "{}" }))
              }
            >
              {busy === "setup" ? "Writing…" : "One-click setup"}
            </button>
            <button
              className="btn"
              disabled={!!busy}
              onClick={() =>
                run("test", () => api("/api/claude/test", { method: "POST", body: "{}" }))
              }
            >
              {busy === "test" ? "Testing…" : "Test connection"}
            </button>
            <button
              className="btn"
              disabled={!!busy}
              onClick={() =>
                run("launch", () => api("/api/claude/launch", { method: "POST", body: "{}" }))
              }
            >
              {busy === "launch" ? "Launching…" : "Launch Claude Code"}
            </button>
            <button
              className="btn danger"
              disabled={!!busy || !claude?.backupExists}
              onClick={() =>
                run("restore", () => api("/api/claude/restore", { method: "POST", body: "{}" }))
              }
            >
              Restore previous config
            </button>
          </div>
          <p className="muted" style={{ marginTop: 12 }}>
            Setup writes <code className="mono">~/.claude/settings.json</code> with{" "}
            <code className="mono">ANTHROPIC_BASE_URL</code>,{" "}
            <code className="mono">ANTHROPIC_AUTH_TOKEN</code>, and{" "}
            <code className="mono">CLAUDE_CODE_AUTO_MODE_SERVER=0</code>, after backing up any existing file.
          </p>
        </div>
      </div>

      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <div className="panel">
          <h2>Manual PowerShell</h2>
          <div className="row" style={{ marginBottom: 10 }}>
            <button
              className="btn"
              onClick={async () => {
                const res = await api<{ key: string }>("/api/gateway-key");
                setKey(res.key);
              }}
            >
              Reveal gateway key
            </button>
          </div>
          <pre className="code">{manual}</pre>
        </div>
        <div className="panel">
          <h2>Last action result</h2>
          <pre className="code">{log || "No action yet."}</pre>
        </div>
      </div>

      <div className="panel" style={{ marginTop: 16 }}>
        <h2>Agentic workflow checklist</h2>
        <p className="muted">
          After setup + a green connection test, verify in Claude Code: Read a file, Edit a file,
          run a terminal command. FreeFlow translates <code className="mono">tool_use</code> /{" "}
          <code className="mono">tool_result</code> and streams SSE event-by-event.
        </p>
      </div>
    </section>
  );
}
