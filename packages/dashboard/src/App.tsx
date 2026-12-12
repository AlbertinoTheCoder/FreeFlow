import { useCallback, useEffect, useMemo, useState } from "react";
import { api, tierBadgeLabel, type Overview } from "./lib/api";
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
  const [modelFilter, setModelFilter] = useState<"all" | "coding" | "tools" | "retired">("all");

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

  const [priorityBusy,setPriorityBusy]=useState(false);
  const automatic=overview?.config.automaticPriority!==false;
  async function changePriority(value?:boolean){
    setPriorityBusy(true);setDragId(null);
    try{
      if(value===undefined){
        await api("/api/models/auto-sort",{method:"POST",body:"{}"});
        showToast(automatic?"Model rankings refreshed":"Ranked order saved as manual priority");
      }else{
        await api("/api/config",{method:"PUT",body:JSON.stringify({automaticPriority:value})});
        showToast(value?"Automatic priority enabled":"Manual priority restored");
      }
      await refresh();
    }catch{showToast("Could not update model priority");}
    finally{setPriorityBusy(false);}
  }
  async function onDrop(targetId: string) {
    if (automatic || priorityBusy || !overview || !dragId || dragId === targetId) return;
    const ids = overview.models.map((m) => m.id);
    const from = ids.indexOf(dragId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const next = [...ids];
    next.splice(from, 1);
    next.splice(to, 0, dragId);
    setDragId(null);
    setPriorityBusy(true);
    try {
      await api("/api/models/priority",{method:"PUT",body:JSON.stringify({orderedIds:next})});
      await refresh();
      showToast("Model priority updated");
    }catch{showToast("Could not save model order");}
    finally{setPriorityBusy(false);}
  }

  const gatewayUp = !error && overview != null;

  const filteredModels = useMemo(() => {
    if (!overview) return [];
    return overview.models.filter((m) => {
      if (modelFilter === "retired") return Boolean(m.retiredAt);
      if (m.retiredAt) return false;
      if (modelFilter === "coding") return (m.codingScore ?? 0) >= 70;
      if (modelFilter === "tools") return m.supportsTools === true;
      return true;
    });
  }, [overview, modelFilter]);

  const paused = overview?.providers.filter(p=>p.configured && p.enabled && p.availability.paused) ?? [];
  const [resetting, setResetting] = useState<string|null>(null);
  async function refreshStatus(id:string) {
    setResetting(id);
    try {
      await api("/api/providers/"+encodeURIComponent(id)+"/refresh-status",{method:"POST",body:"{}"});
      await refresh();
      showToast("Pause cleared. The next request will check availability.");
    } catch { showToast("Could not clear this provider's pause."); }
    finally { setResetting(null); }
  }
  const healthyConfigured = overview
    ? overview.providers.filter((p) => p.configured && p.availability.state === "available").length
    : 0;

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
            {paused.length>0 && (
              <div className="callout warn row" role="status">
                <strong>Routing paused or limited</strong>
                <span>{paused.map(p=>p.name+" ("+p.availability.label.toLowerCase()+")").join(", ")}</span>
                <button className="btn" onClick={()=>setTab("keys")}>View providers</button>
              </div>
            )}
            <div className="stat-row">
              <div className="stat">
                <div className="stat-label">Providers</div>
                <div className="stat-value">
                  {overview.providers.filter((p) => p.configured).length}/
                  {overview.providers.length}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Healthy</div>
                <div className="stat-value">{healthyConfigured}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Models</div>
                <div className="stat-value">
                  {overview.models.filter((m) => !m.retiredAt).length}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Catalog</div>
                <div className="stat-value" style={{ fontSize: "1rem" }}>
                  {overview.catalog?.total ?? overview.providers.length}
                </div>
              </div>
            </div>
            {overview.catalog && (
              <p className="muted" style={{ marginTop: -8 }}>
                Seed tiers — permanent {overview.catalog.counts.permanent} · community{" "}
                {overview.catalog.counts.community} · trial {overview.catalog.counts.trial_credit} ·
                paid {overview.catalog.counts.paid}
              </p>
            )}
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
            <div className="row" style={{ marginBottom: 12 }}>
              <button
                className="btn"
                onClick={() =>
                  void api("/api/health/check", { method: "POST", body: "{}" }).then(() => {
                    showToast("Health check finished");
                    return refresh();
                  })
                }
              >
                Run health checks
              </button>
            </div>
            <div className="stack">
              {[...overview.providers].sort((a,b)=>
                Number(b.configured)-Number(a.configured) ||
                Number(b.availability.paused)-Number(a.availability.paused)
              ).map((p) => (
                <div className="panel" key={p.id}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <strong>{p.name}</strong>
                    <div className="row" style={{ gap: 6 }}>
                      <span className="badge">{tierBadgeLabel(p.freeTierKind)}</span>
                      {p.configured ? (
                        <span className={"badge dot " + (p.availability.state==="available" ? "ok" :
                          p.availability.state==="unknown" ? "" : "warn warn-badge")}>
                          {p.availability.label}
                          {p.availability.state==="available" && p.lastLatencyMs!=null ? " · "+p.lastLatencyMs+"ms" : ""}
                        </span>
                      ) : <span className="badge">Not configured</span>}
                    </div>
                  </div>
                  <p className="muted">{p.freeTierNotes}</p>
                  {p.configured && p.availability.paused && (
                    <div className="callout warn row" style={{justifyContent:"space-between"}}>
                      <span>{p.availability.until
                        ? "Retry after "+new Date(p.availability.until).toLocaleString()
                        : "No reset time reported. Refresh after your free allowance returns."}</span>
                      <button className="btn" disabled={resetting!==null} onClick={()=>void refreshStatus(p.id)}>
                        {resetting===p.id ? "Refreshing…" : "Refresh status"}
                      </button>
                    </div>
                  )}
                  {p.lastError && !p.availability.paused ? <p className="err muted">{p.lastError}</p> : null}
                  <div className="row">
                    {p.keyUrl ? (
                      <a className="btn" href={p.keyUrl} target="_blank" rel="noreferrer">
                        Open key console
                      </a>
                    ) : null}
                    <button
                      className="btn"
                      disabled={!p.configured || p.availability.paused}
                      onClick={() =>
                        void api(`/api/providers/${p.id}/test`, {
                          method: "POST",
                          body: "{}",
                        }).then((r) => {
                          showToast("Provider test finished");
                          setToast(JSON.stringify(r));
                          return refresh();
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
              {automatic ? "Automatic routing favors coding and reliable tool use over raw speed." : "Drag models to change the saved fallback priority."}
              {" "}Free-only eligibility checks still apply.
            </p>
            <div className="row" style={{ marginBottom: 16, flexWrap: "wrap", gap: 8 }}>
              <button
                className="btn primary"
                onClick={() =>
                  void api("/api/models/refresh", { method: "POST", body: "{}" }).then(refresh)
                }
              >
                Refresh catalogs
              </button>
              <button className="btn" disabled={priorityBusy} onClick={()=>void changePriority()}>Auto-sort models</button>
              <label className="ranking-toggle">
                <input type="checkbox" checked={automatic} disabled={priorityBusy} onChange={(e)=>void changePriority(e.currentTarget.checked)} />
                Automatic priority
              </label>
              {(
                [
                  ["all", "All active"],
                  ["coding", "Coding-capable"],
                  ["tools", "Tools"],
                  ["retired", "Retired"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={`btn ${modelFilter === id ? "primary" : ""}`}
                  onClick={() => setModelFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="panel">
              {filteredModels.length === 0 ? (
                <p className="muted">No models in this filter — add a free provider key first.</p>
              ) : (
                filteredModels.map((m) => (
                  <div
                    key={m.id}
                    className="model-item"
                    draggable={!automatic&&!priorityBusy&&!m.retiredAt}
                    onDragStart={(e)=>{e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",m.id);setDragId(m.id);}}
                    onDragEnd={()=>setDragId(null)}
                    onDragOver={(e)=>{if(!automatic&&!m.retiredAt)e.preventDefault();}}
                    onDrop={(e)=>{e.preventDefault();if(!m.retiredAt)void onDrop(m.id);}}
                    title={automatic?"Ranked automatically":"Drag to reorder fallback priority"}
                  >
                    <div>
                      <div className="mono">{m.id}</div>
                      <div className="muted">
                        {automatic?(m.ranking?.available?"Eligible for routing":"Paused or ineligible"):"Manual priority "+m.priority}
                        {m.isFree === true ? " · free" : m.isFree === false ? " · paid" : ""}
                        {m.contextLength != null
                          ? ` · ctx ${(m.contextLength / 1000).toFixed(0)}k`
                          : ""}
                        {m.supportsTools === true
                          ? " · tools"
                          : m.supportsTools === false
                            ? " · no-tools"
                            : ""}
                        {m.supportsVision === true ? " · vision" : ""}
                        {m.codingScore != null ? ` · coding ${m.codingScore}` : ""}
                        {m.rateLimits?.rpm != null ? ` · ${m.rateLimits.rpm} rpm` : ""}
                        {m.retiredAt ? " · RETIRED" : ""}
                      </div>
                    </div>
                    {m.ranking&&<details className="ranking-detail">
                      <summary aria-label={"Why "+m.id+" ranks here"}><span className="badge">Quality {m.ranking.score}/100</span></summary>
                      <ul>{m.ranking.reasons.map(reason=><li key={reason}>{reason}</li>)}</ul>
                      <div>{m.ranking.benchmark?<a href={m.ranking.benchmark.source} target="_blank" rel="noreferrer">{m.ranking.benchmark.name}: {m.ranking.benchmark.percent}%</a>:"No sourced coding benchmark"}
                        {m.ranking.benchmark&&<small> ({m.ranking.benchmark.condition})</small>}</div>
                      <div>{m.ranking.quota?
                        "Reported quota ("+m.ranking.quota.source.replaceAll("_"," ")+"): "+(m.ranking.quota.requests??"unknown")+" requests / "+(m.ranking.quota.tokens??"unknown")+" tokens":
                        "Remaining quota unknown"}</div>
                    </details>}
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
            <p className="lead">Errors are redacted. Expand a long error to read the details.</p>
            <div className="panel table-wrap" tabIndex={0} role="region" aria-label="Scrollable request history">
              <table className="request-history">
                <colgroup><col className="when"/><col className="model"/><col className="provider"/><col className="status"/><col className="latency"/><col className="tokens"/><col/></colgroup>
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
                      <td className="err">{String(r.error??"").length>96?
                        <details><summary>{String(r.error).slice(0,93)}…</summary><div>{String(r.error)}</div></details>:
                        String(r.error??"")}</td>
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
