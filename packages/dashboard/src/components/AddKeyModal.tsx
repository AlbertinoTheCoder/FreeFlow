import { useMemo, useState } from "react";
import { api, RETIRED_PROVIDERS, tierBadgeLabel, type FreeTierKind, type Overview } from "../lib/api";

function TierBadge({ kind }: { kind?: FreeTierKind | null }) {
  const label = tierBadgeLabel(kind);
  const cls =
    kind === "permanent"
      ? "ok"
      : kind === "community"
        ? ""
        : kind === "trial_credit"
          ? "warn-badge"
          : "warn-badge";
  return <span className={`badge ${cls}`}>{label}</span>;
}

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

  const permanent = overview.providers.filter((p) => p.freeTierKind === "permanent");
  const community = overview.providers.filter((p) => p.freeTierKind === "community");
  const trial = overview.providers.filter((p) => p.freeTierKind === "trial_credit");
  const paid = overview.providers.filter(
    (p) => p.freeTierKind === "paid" || (!p.freeTierKind && !p.supportsFreeOnly),
  );
  // Legacy fallback if freeTierKind missing
  const freeLegacy = overview.providers.filter(
    (p) => p.supportsFreeOnly && !p.freeTierKind && p.id !== "custom",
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

  const freeCount =
    permanent.length + community.length + (freeLegacy.length ? freeLegacy.length : 0);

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
          supported), and Connect — keys are encrypted at rest. With freeOnly on, only{" "}
          <strong>permanent</strong> and <strong>community</strong> tiers route.
        </p>

        <label className="field">
          <span>Provider ({freeCount} free-capable in freeOnly)</span>
          <select
            value={providerId}
            onChange={(e) => {
              setProviderId(e.target.value);
              setResult(null);
              setError(null);
            }}
          >
            <optgroup label="Permanent free">
              {permanent.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.allowsAnonymous ? " · anonymous OK" : ""}
                </option>
              ))}
              {freeLegacy.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Community gateways">
              {community.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Trial credit (blocked by freeOnly)">
              {trial.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            <optgroup label="Paid (blocked by freeOnly)">
              {paid.map((p) => (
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
            <div className="row" style={{ marginBottom: 8, gap: 8 }}>
              <TierBadge kind={provider.freeTierKind} />
              {provider.toolCalling && provider.toolCalling !== "unknown" ? (
                <span className="badge">tools: {provider.toolCalling}</span>
              ) : null}
              {provider.healthy === true ? (
                <span className="badge ok">healthy</span>
              ) : provider.healthy === false ? (
                <span className="badge warn-badge">unhealthy</span>
              ) : null}
            </div>
            <p>{provider.freeTierNotes}</p>
            <div className="row">
              {provider.keyUrl ? (
                <a className="btn primary" href={provider.keyUrl} target="_blank" rel="noreferrer">
                  Open key console
                </a>
              ) : null}
              {provider.docsUrl ? (
                <a className="btn" href={provider.docsUrl} target="_blank" rel="noreferrer">
                  Docs
                </a>
              ) : null}
              {provider.freeTierKind !== "permanent" &&
                provider.freeTierKind !== "community" && (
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
