import { useCallback, useEffect, useState } from "react";
import { api, type Overview } from "./lib/api";
import { AddKeyModal } from "./components/AddKeyModal";
import { IntegrationsPage } from "./pages/IntegrationsPage";
import { ClaudeCodePage } from "./pages/ClaudeCodePage";

type Tab =
  | "overview"
  | "keys"
  | "models"
  | "integrations"
  | "claude"
  | "logs"
  | "settings";

export function App() {
  const [tab, setTab] = useState<Tab>("overview");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await api<Overview>("/api/overview");
      setOverview(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 12_000);
    return () => clearInterval(t);
  }, [refresh]);

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  }

  async function onDrop(targetId: string) {
    if (!overview || !dragId || dragId === targetId) return;
    const ids = overview.models.map((m) => m.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(to, 0, dragId);
    await api("/api/models/priority", {
      method: "PUT",
      body: JSON.stringify({ orderedIds: next }),
    });
    setDragId(null);
    await refresh();
    showToast("Model priority updated");
  }

  const gatewayUp = !error && overview != null;

  return (
    <div className="app">
      <aside className="nav">
        <div className="brand">
          Free<span>Flow</span>
        </div>
        <div className={`status-pill ${gatewayUp ? "up" : "down"}`} title="Local gateway status">
          <span className="pulse" />
          {loading ? "Starting…" : gatewayUp ? "Gateway online" : "Gateway offline"}
        </div>
        <button className="btn primary add-key" onClick={() => setAddOpen(true)}>
          + Add API Key
        </button>
        <nav className="nav-links">
          {(
            [
              ["overview", "Overview"],
              ["keys", "Providers"],
              ["models", "Models"],
              ["integrations", "Integrations"],
              ["claude", "Claude Code"],
              ["logs", "Request log"],
              ["settings", "Settings"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className={tab === id ? "active" : ""}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="nav-foot mono muted">
          {overview?.config.freeOnly ? "freeOnly · on" : "freeOnly · off"}
          <br />
          {overview?.security?.secretStorage ?? "…"}
          <br />
          {overview?.gatewayKeyPreview}
        </div>
      </aside>

      <main className="main">
        {toast && <div className="toast">{toast}</div>}
        {error && (
          <div className="callout danger fade-in" style={{ marginBottom: 16 }}>
            Cannot reach gateway: {error}
          </div>
        )}
        {loading && !overview && <div className="skeleton-block fade-in">Loading FreeFlow…</div>}

        {tab === "overview" && overview && (
          <section className="fade-in">
            <h1>Overview</h1>
            <p className="lead">
              FreeFlow stacks legitimate free provider allowances behind one local API. It does not
              unlock paid models for free.
            </p>
            <div className="stat-row">
              <div className="stat">
                <div className="stat-label">Providers</div>
                <div className="stat-value">
                  {overview.providers.filter((p) => p.configured).length}/
                  {overview.providers.length}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Models</div>
                <div className="stat-value">{overview.models.length}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Cooldowns</div>
                <div className="stat-value">{overview.cooldowns.length}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Bind</div>
                <div className="stat-value mono" style={{ fontSize: "1rem" }}>
                  {overview.config.host}:{overview.config.port}
                </div>
              </div>
            </div>
            <div className="grid cols-2">
              <div className="panel">
                <h2>Token usage (recorded only)</h2>
                {overview.tokenUsageDaily.length === 0 ? (
                  <p className="muted">No usage yet — numbers appear after real requests.</p>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Prompt</th>
                        <th>Completion</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.tokenUsageDaily.map((row) => (
                        <tr key={String(row.date)}>
                          <td className="mono">{String(row.date)}</td>
                          <td>{String(row.prompt_tokens)}</td>
                          <td>{String(row.completion_tokens)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="panel">
                <h2>Recent activity</h2>
                {overview.recentRequests.length === 0 ? (
                  <p className="muted">No requests logged.</p>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Model</th>
                        <th>ms</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {overview.recentRequests.slice(0, 8).map((r) => (
                        <tr key={String(r.id)}>
                          <td className="mono">{String(r.created_at).slice(11, 19)}</td>
                          <td className="mono">
                            {String(r.model_used ?? r.model_requested ?? "").slice(0, 28)}
                          </td>
                          <td>{String(r.latency_ms ?? "")}</td>
                          <td>{String(r.status_code ?? "")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </section>
        )}

        {tab === "keys" && overview && (
          <section className="fade-in">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <h1>Providers</h1>
                <p className="lead">Manage encrypted provider credentials and connection health.</p>
              </div>
              <button className="btn primary" onClick={() => setAddOpen(true)}>
                + Add API Key
              </button>
            </div>
            <div className="stack">
              {overview.providers.map((p) => (
                <div className="panel" key={p.id}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <strong>{p.name}</strong>
                    <span className={`badge dot ${p.configured ? "ok" : ""}`}>
                      {p.configured ? "Connected" : "Not configured"}
                    </span>
                  </div>
                  <p className="muted">{p.freeTierNotes}</p>
                  <div className="row">
                    <a className="btn" href={p.keyUrl} target="_blank" rel="noreferrer">
                      Get API key
                    </a>
                    <button
                      className="btn"
                      disabled={!p.configured}
                      onClick={() =>
                        void api(`/api/providers/${p.id}/test`, {
                          method: "POST",
                          body: "{}",
                        }).then((r) => {
                          showToast("Provider test finished");
                          setToast(JSON.stringify(r));
                        })
                      }
                    >
                      Test connection
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === "models" && overview && (
          <section className="fade-in">
            <h1>Models</h1>
            <p className="lead">
              Drag to set fallback priority. With freeOnly on, paid routes are never selected silently.
            </p>
            <div className="row" style={{ marginBottom: 16 }}>
              <button
                className="btn primary"
                onClick={() =>
                  void api("/api/models/refresh", { method: "POST", body: "{}" }).then(refresh)
                }
              >
                Refresh catalogs
              </button>
            </div>
            <div className="panel">
              {overview.models.length === 0 ? (
                <p className="muted">No models yet — add a free provider key first.</p>
              ) : (
                overview.models.map((m) => (
                  <div
                    key={m.id}
                    className="model-item"
                    draggable
                    onDragStart={() => setDragId(m.id)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => void onDrop(m.id)}
                    title="Drag to reorder fallback priority"
                  >
                    <div>
                      <div className="mono">{m.id}</div>
                      <div className="muted">
                        priority {m.priority}
                        {m.isFree === true ? " · free" : m.isFree === false ? " · paid" : ""}
                      </div>
                    </div>
                    <span className="badge">{m.providerId}</span>
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        {tab === "integrations" && overview && (
          <IntegrationsPage overview={overview} onRefresh={refresh} />
        )}

        {tab === "claude" && (
          <ClaudeCodePage overview={overview} onRefresh={refresh} />
        )}

        {tab === "logs" && overview && (
          <section className="fade-in">
            <h1>Request history</h1>
            <p className="lead">Errors are redacted — API keys never appear here.</p>
            <div className="panel table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Model</th>
                    <th>Provider</th>
                    <th>Status</th>
                    <th>Latency</th>
                    <th>Tokens</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.recentRequests.map((r) => (
                    <tr key={String(r.id)}>
                      <td className="mono">{String(r.created_at).slice(11, 19)}</td>
                      <td className="mono">
                        {String(r.model_used ?? r.model_requested ?? "")}
                      </td>
                      <td>{String(r.provider_id ?? "")}</td>
                      <td>{String(r.status_code ?? "")}</td>
                      <td>{String(r.latency_ms ?? "")}ms</td>
                      <td className="mono">
                        {String(r.prompt_tokens ?? "—")}/{String(r.completion_tokens ?? "—")}
                      </td>
                      <td className="err">{String(r.error ?? "")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "settings" && overview && (
          <section className="fade-in">
            <h1>Settings</h1>
            <p className="lead">Local-only gateway. No telemetry. No accounts.</p>
            <div className="panel stack">
              <label className="switch-row">
                <div>
                  <strong>freeOnly mode</strong>
                  <div className="muted">
                    When on, FreeFlow refuses providers/models that are not free-capable by default.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={overview.config.freeOnly}
                  onChange={(e) =>
                    void api("/api/config", {
                      method: "PUT",
                      body: JSON.stringify({ freeOnly: e.target.checked }),
                    }).then(refresh)
                  }
                />
              </label>
              <div className="muted mono">
                Secret storage: {overview.security?.secretStorage}
                <br />
                Bind: {overview.security?.bindHost}:{overview.config.port}
                <br />
                Telemetry: {String(overview.security?.telemetry)}
              </div>
              <button
                className="btn"
                onClick={() =>
                  void api<{ key: string }>("/api/gateway-key").then((r) => {
                    void navigator.clipboard.writeText(r.key);
                    showToast("Gateway key copied");
                  })
                }
              >
                Copy gateway API key
              </button>
              <button
                className="btn danger"
                onClick={() =>
                  void api("/api/gateway-key/rotate", { method: "POST", body: "{}" }).then(
                    refresh,
                  )
                }
              >
                Rotate gateway key
              </button>
            </div>
          </section>
        )}
      </main>

      {overview && (
        <AddKeyModal
          overview={overview}
          open={addOpen}
          onClose={() => setAddOpen(false)}
          onDone={async () => {
            await refresh();
            showToast("Provider connected");
          }}
        />
      )}
    </div>
  );
}
