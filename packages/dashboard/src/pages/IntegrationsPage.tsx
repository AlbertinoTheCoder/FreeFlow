import { useState } from "react";
import { api, type Overview } from "../lib/api";

export function IntegrationsPage({
  overview,
  onRefresh,
}: {
  overview: Overview;
  onRefresh: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [log, setLog] = useState("");
  const [cwd, setCwd] = useState("");
  const agents = overview.agents;

  async function run(id: string, action: "setup" | "test" | "launch" | "restore") {
    setBusy(`${id}:${action}`);
    try {
      const body =
        action === "launch" || action === "setup"
          ? JSON.stringify({ cwd: cwd || undefined })
          : "{}";
      const res = await api(`/api/agents/${id}/${action}`, { method: "POST", body });
      setLog(JSON.stringify(res, null, 2));
      await onRefresh();
    } catch (err) {
      setLog(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="fade-in">
      <h1>Coding agents</h1>
      <p className="lead">
        One-click setup where supported. Only <strong>Claude Code</strong> is marked verified —
        it uses FreeFlow’s Anthropic Messages gateway. Other agents are wired for OpenAI-compatible
        <code className="mono"> /v1</code> but are not claimed compatible until a live test succeeds
        on your machine.
      </p>

      <div className="panel" style={{ marginBottom: 16 }}>
        <label className="field">
          <span>Project folder (optional, for launch)</span>
          <input
            value={cwd}
            onChange={(e) => setCwd(e.target.value)}
            placeholder="E:\projects\my-app"
          />
        </label>
      </div>

      <div className="grid cols-2">
        {(agents?.catalog || []).map((agent) => {
          const det = agents?.detection?.[agent.id];
          return (
            <div className="panel agent-card" key={agent.id}>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <h3 style={{ margin: 0 }}>{agent.name}</h3>
                <span className={`badge dot ${agent.verified ? "ok" : "warn"}`}>
                  {agent.verified ? "Verified protocol" : "Untested live"}
                </span>
              </div>
              <p className="muted">{agent.notes}</p>
              <div className="row" style={{ marginBottom: 8 }}>
                <span className={`badge dot ${det?.installed ? "ok" : ""}`}>
                  {det?.installed ? "Installed" : "Not found"}
                </span>
                <span className={`badge dot ${det?.configured ? "ok" : ""}`}>
                  {det?.configured ? "Configured" : "Not configured"}
                </span>
              </div>
              {!det?.installed && <p className="muted mono">{agent.installHint}</p>}
              <div className="row">
                <button
                  className="btn primary"
                  disabled={!!busy}
                  onClick={() => void run(agent.id, "setup")}
                  title="Write local config / show instructions"
                >
                  Setup
                </button>
                <button
                  className="btn"
                  disabled={!!busy}
                  onClick={() => void run(agent.id, "test")}
                >
                  Test
                </button>
                <button
                  className="btn"
                  disabled={!!busy || !det?.installed}
                  onClick={() => void run(agent.id, "launch")}
                >
                  Launch
                </button>
                <button
                  className="btn danger"
                  disabled={!!busy}
                  onClick={() => void run(agent.id, "restore")}
                >
                  Restore
                </button>
                <a className="btn ghost" href={agent.docsUrl} target="_blank" rel="noreferrer">
                  Docs
                </a>
              </div>
            </div>
          );
        })}
      </div>

      <div className="panel" style={{ marginTop: 16 }}>
        <h2>Last result</h2>
        <pre className="code">{log || "No action yet."}</pre>
      </div>
    </section>
  );
}
