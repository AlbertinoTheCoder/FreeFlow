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
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const provider = useMemo(
    () => overview.providers.find((p) => p.id === providerId),
    [overview.providers, providerId],
  );

  const freeProviders = overview.providers.filter((p) => p.supportsFreeOnly);
  const otherProviders = overview.providers.filter((p) => !p.supportsFreeOnly);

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
        anonymous?: boolean;
      }>(`/api/providers/${providerId}/connect`, {
        method: "POST",
        body: JSON.stringify({
          apiKey: apiKey.trim() || undefined,
          baseUrl:
            providerId === "custom" || baseUrl.trim()
              ? baseUrl.trim() || undefined
              : undefined,
          accountId: accountId.trim() || undefined,
        }),
      });
      if (!res.ok) {
        setError(res.error || res.note || "Connection failed");
      } else {
        setResult(
          `Connected in ${res.latencyMs}ms · ${res.discovered ?? res.modelCount} models\n${(res.sample || []).join("\n")}\n${res.note || ""}`,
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

  const isRetired = RETIRED_PROVIDERS.some((r) => r.id === providerId);

  const canConnect =
    !isRetired &&
    (providerId === "custom"
      ? Boolean(baseUrl.trim() && (apiKey.trim() || provider?.allowsAnonymous))
      : provider?.allowsAnonymous
        ? true
        : provider?.requiresAccountId
          ? Boolean(apiKey.trim() && accountId.trim())
          : Boolean(apiKey.trim()));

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
          FreeFlow stacks many free-capable providers. Pick one, paste a key (or use anonymous where
          supported), and Connect — keys are encrypted at rest.
        </p>

        <label className="field">
          <span>Provider ({freeProviders.length} free-capable)</span>
          <select
            value={providerId}
            onChange={(e) => {
              setProviderId(e.target.value);
              setResult(null);
              setError(null);
            }}
          >
            <optgroup label="Free-capable (freeOnly)">
              {freeProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.allowsAnonymous ? " · anonymous OK" : ""}
                </option>
              ))}
            </optgroup>
            <optgroup label="Not free-default (blocked by freeOnly)">
              {otherProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Retired">
              {RETIRED_PROVIDERS.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </optgroup>
          </select>
        </label>

        {RETIRED_PROVIDERS.filter((r) => r.id === providerId).map((r) => (
          <div key={r.id} className="callout warn">
            <strong>{r.name}</strong> — {r.note}
          </div>
        ))}

        {provider && (
          <div className="callout">
            <p>{provider.freeTierNotes}</p>
            <div className="row">
              {provider.keyUrl ? (
                <a className="btn" href={provider.keyUrl} target="_blank" rel="noreferrer">
                  Open key page
                </a>
              ) : null}
              {!provider.supportsFreeOnly && (
                <span className="badge warn-badge">Blocked by freeOnly by default</span>
              )}
            </div>
          </div>
        )}

        {provider?.requiresAccountId && (
          <label className="field">
            <span>Cloudflare Account ID</span>
            <input
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              placeholder="From Cloudflare dashboard URL / Workers AI"
              autoComplete="off"
            />
          </label>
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
          <span>
            API key
            {provider?.allowsAnonymous ? " (optional — leave empty for anonymous)" : ""}
          </span>
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              provider?.allowsAnonymous
                ? "Leave empty for anonymous free sandbox"
                : "Paste key — never shared outside this provider"
            }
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
            disabled={busy || !canConnect}
            onClick={() => void connect()}
          >
            {busy ? "Connecting…" : "Connect"}
          </button>
        </div>
      </div>
    </div>
  );
}
