import { useMemo, useState } from "react";
import { api, RETIRED_PROVIDERS, type Overview } from "../lib/api";

export function AddKeyModal({
  overview,
  open,
  onClose,
  onDone,
}: {
  overview: Overview;
  open: boolean;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const [providerId, setProviderId] = useState<string>("groq");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const provider = useMemo(
    () => overview.providers.find((p) => p.id === providerId),
    [overview.providers, providerId],
  );

  if (!open) return null;

  async function connect() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api<{
        ok: boolean;
        error?: string;
        discovered?: number;
        modelCount?: number;
        sample?: string[];
        note?: string;
        latencyMs?: number;
      }>(`/api/providers/${providerId}/connect`, {
        method: "POST",
        body: JSON.stringify({
          apiKey,
          baseUrl: providerId === "custom" ? baseUrl : undefined,
        }),
      });
      if (!res.ok) {
        setError(res.error || res.note || "Connection failed");
      } else {
        setResult(
          `Connected in ${res.latencyMs}ms · ${res.discovered ?? res.modelCount} models routed\n${(res.sample || []).join("\n")}\n${res.note || ""}`,
        );
        setApiKey("");
        await onDone();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal"
        role="dialog"
        aria-labelledby="add-key-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2 id="add-key-title">Add API Key</h2>
          <button className="btn ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <p className="muted">
          Select a provider, paste your key, and FreeFlow will validate it, discover models, and
          configure routing. Keys are encrypted at rest.
        </p>

        <label className="field">
          <span>Provider</span>
          <select value={providerId} onChange={(e) => setProviderId(e.target.value)}>
            {overview.providers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.supportsFreeOnly ? "" : " (not free-default)"}
              </option>
            ))}
          </select>
        </label>

        {RETIRED_PROVIDERS.map((r) => (
          <div key={r.id} className="callout warn">
            <strong>{r.name}</strong> — {r.note}
          </div>
        ))}

        {provider && (
          <div className="callout">
            <p>{provider.freeTierNotes}</p>
            <div className="row">
              <a className="btn" href={provider.keyUrl} target="_blank" rel="noreferrer">
                Open key page
              </a>
              {!provider.supportsFreeOnly && (
                <span className="badge warn-badge" title="Disabled while freeOnly is on">
                  Blocked by freeOnly by default
                </span>
              )}
            </div>
          </div>
        )}

        {providerId === "custom" && (
          <label className="field">
            <span>Base URL (OpenAI-compatible)</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://127.0.0.1:11434/v1"
            />
          </label>
        )}

        <label className="field">
          <span>API key</span>
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Paste key — never shared outside this provider"
          />
        </label>

        {error && <div className="callout danger">{error}</div>}
        {result && <pre className="code">{result}</pre>}

        <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy || !apiKey.trim() || (providerId === "custom" && !baseUrl.trim())}
            onClick={() => void connect()}
          >
            {busy ? "Connecting…" : "Connect"}
          </button>
        </div>
      </div>
    </div>
  );
}
