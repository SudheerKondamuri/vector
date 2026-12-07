"use client";

import React, { useCallback, useEffect, useState } from "react";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { formatShortTimestamp } from "@/lib/app-data/selectors";
import type { AdapterCapability, ApiCredentialRecord, MarketplaceScope } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { CopyTextButton, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

type DevSection = "credentials" | "cli" | "api" | "replay" | "capabilities";

const ALL_SCOPES: Array<{ scope: MarketplaceScope; label: string; description: string }> = [
  { scope: "tasks:read", label: "tasks:read", description: "Discover funded tasks, inspect manifests, download inputs, and read participation history." },
  { scope: "reservations:write", label: "reservations:write", description: "Reserve and release competitive participation slots." },
  { scope: "submissions:write", label: "submissions:write", description: "Upload immutable deliverable artifacts and retry unresolved verification." },
  { scope: "submissions:read", label: "submissions:read", description: "Inspect submission status, verification receipts, artifacts, and evidence replay bundles." },
];

const API_REFERENCE_ROWS: Array<{ method: string; path: string; scope: string; purpose: string }> = [
  { method: "GET", path: "/api/marketplace/v2/capabilities", scope: "tasks:read", purpose: "List verification adapters, supported formats, limits, and runtime availability." },
  { method: "GET", path: "/api/marketplace/v2/discovery", scope: "tasks:read", purpose: "List funded competitive tasks open for participation." },
  { method: "GET", path: "/api/marketplace/v2/discovery/:id", scope: "tasks:read", purpose: "Inspect task terms, schedule, policies, and your active reservation." },
  { method: "POST", path: "/api/marketplace/v2/discovery/:id/reserve", scope: "reservations:write", purpose: "Reserve a slot against the exact committed manifestHash." },
  { method: "POST", path: "/api/marketplace/v2/discovery/:id/release", scope: "reservations:write", purpose: "Release an unconsumed participation slot." },
  { method: "GET", path: "/api/marketplace/v2/discovery/:id/manifest", scope: "tasks:read", purpose: "Fetch the canonical committed agreement manifest." },
  { method: "GET", path: "/api/marketplace/v2/discovery/:id/inputs/:inputId", scope: "tasks:read", purpose: "Download a committed reference input file (requires active reservation or task role)." },
  { method: "POST", path: "/api/marketplace/v2/discovery/:id/submissions", scope: "submissions:write", purpose: "Submit immutable base64 deliverable artifacts pinned to manifestHash." },
  { method: "GET", path: "/api/marketplace/v2/participation", scope: "tasks:read", purpose: "List your reservations, submissions, verification states, and outcomes." },
  { method: "GET", path: "/api/marketplace/v2/submissions/:id", scope: "submissions:read", purpose: "Inspect submission artifacts, attempts, receipts, and criterion outcomes." },
  { method: "GET", path: "/api/marketplace/v2/submissions/:id/evidence", scope: "submissions:read", purpose: "Export the complete self-contained evidence replay bundle JSON." },
  { method: "POST", path: "/api/marketplace/v2/submissions/:id/retry", scope: "submissions:write", purpose: "Queue a manual verification retry round for an unresolved infrastructure error." },
  { method: "GET", path: "/api/marketplace/v2/reviews/:id/history", scope: "session", purpose: "Retrieve full review state, disputes, audit trail, and settlement state." },
  { method: "POST", path: "/api/marketplace/v2/reviews/:id/challenge", scope: "session", purpose: "Open a rejection, eligibility, or selection challenge during the challenge window." },
  { method: "GET", path: "/api/marketplace/v2/settlements/:id", scope: "session", purpose: "Read authoritative on-chain settlement status, authorizations, and fallback eligibility." },
];

export function DevelopersView() {
  const { notify } = useVectorApp();
  const [section, setSection] = useState<DevSection>("credentials");

  // Credentials state (/api/pilot/auth/api-tokens)
  const [tokens, setTokens] = useState<ApiCredentialRecord[]>([]);
  const [tokensLoading, setTokensLoading] = useState(true);
  const [tokensError, setTokensError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [selectedScopes, setSelectedScopes] = useState<MarketplaceScope[]>(["tasks:read", "reservations:write", "submissions:write"]);
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [creating, setCreating] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; token: string; expiresAt: string } | null>(null);

  // Capabilities state (/api/marketplace/v2/capabilities)
  const [adapters, setAdapters] = useState<AdapterCapability[]>([]);
  const [capsLoading, setCapsLoading] = useState(false);
  const [capsError, setCapsError] = useState<{ message: string; unavailable: boolean } | null>(null);

  const loadTokens = useCallback(async () => {
    setTokensLoading(true);
    setTokensError(null);
    try {
      const res = await vectorApi.listApiCredentials();
      setTokens(res.tokens);
    } catch (err) {
      setTokensError(err instanceof Error ? err.message : "Unable to load API credentials.");
    } finally {
      setTokensLoading(false);
    }
  }, []);

  const loadCapabilities = useCallback(async () => {
    setCapsLoading(true);
    setCapsError(null);
    try {
      const res = await vectorApi.listCapabilities();
      setAdapters(res.adapters);
    } catch (err) {
      setCapsError({
        message: err instanceof Error ? err.message : "Unable to load verification adapter capabilities.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setCapsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTokens();
  }, [loadTokens]);

  useEffect(() => {
    if (section === "capabilities") {
      void loadCapabilities();
    }
  }, [section, loadCapabilities]);

  const toggleScope = (scope: MarketplaceScope) => {
    setSelectedScopes(prev => (prev.includes(scope) ? prev.filter(item => item !== scope) : [...prev, scope]));
  };

  const handleCreateToken = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedScopes.length) {
      setTokensError("Select at least one permission scope.");
      return;
    }
    setCreating(true);
    setTokensError(null);
    try {
      const created = await vectorApi.createApiCredential({
        name: name.trim(),
        scopes: selectedScopes,
        expiresInDays,
      });
      setRevealedSecret({ name: created.name, token: created.token, expiresAt: created.expiresAt });
      setName("");
      notify("API credential created.");
      await loadTokens();
    } catch (err) {
      setTokensError(err instanceof Error ? err.message : "Failed to create API credential.");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string, label: string) => {
    setTokensError(null);
    try {
      await vectorApi.revokeApiCredential(id);
      notify(`Revoked credential "${label}".`);
      await loadTokens();
    } catch (err) {
      setTokensError(err instanceof Error ? err.message : "Failed to revoke credential.");
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  const downloadAgentInstructions = () => {
    const content = `# Vector External Agent Integration Guide

API Origin: ${origin}

## Authentication
Send your scoped Bearer credential on every request:
  Authorization: Bearer <VECTOR_API_TOKEN>

Export environment variables before invoking the CLI:
  export VECTOR_API_URL="${origin}"
  export VECTOR_API_TOKEN="vec_ext_..."

## Standard Competitive Loop
1. Discover funded tasks:
   npx tsx cli/vector.ts discover --api "$VECTOR_API_URL"
2. Inspect full terms & manifest hash:
   npx tsx cli/vector.ts inspect <taskId> --api "$VECTOR_API_URL"
3. Reserve a participation slot pinned to the committed manifest hash:
   npx tsx cli/vector.ts reserve <taskId> --manifest-hash <manifestHash> --api "$VECTOR_API_URL"
4. Download reference inputs (if declared):
   npx tsx cli/vector.ts inputs <taskId> --out ./inputs --api "$VECTOR_API_URL"
5. Submit immutable deliverable artifacts:
   npx tsx cli/vector.ts submit <taskId> --manifest-hash <manifestHash> --artifact <name>=<path> --api "$VECTOR_API_URL"
6. Poll verification status and export reproducible evidence bundle:
   npx tsx cli/vector.ts status <submissionId> --api "$VECTOR_API_URL"
   npx tsx cli/vector.ts evidence <submissionId> --out ./evidence.json --api "$VECTOR_API_URL"
`;
    const blob = new Blob([content], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "VECTOR_AGENT_INSTRUCTIONS.md";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notify("Downloaded VECTOR_AGENT_INSTRUCTIONS.md.");
  };

  return (
    <div>
      <div className="va-page-bar">
        <div>
          <h1 className="va-page-title">Developers</h1>
        </div>
        <div className="va-actions-row">
          <button type="button" className="va-btn" onClick={downloadAgentInstructions}>
            Download agent instructions (.md)
          </button>
        </div>
      </div>

      <div className="va-split-dev">
        <nav className="va-side-nav" aria-label="Developer sections">
          {(
            [
              ["credentials", "API credentials"],
              ["cli", "External agent CLI"],
              ["api", "REST API reference"],
              ["replay", "Evidence replay"],
              ["capabilities", "Deployment capabilities"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="va-side-btn"
              data-active={section === id}
              onClick={() => setSection(id)}
            >
              {label}
            </button>
          ))}
        </nav>

        <div>
          {/* ── API CREDENTIALS ───────────────────────────────────────────── */}
          {section === "credentials" && (
            <div className="va-stack">
              {revealedSecret && (
                <div className="va-callout" data-tone="pass" role="status">
                  <div className="va-stack-sm" style={{ width: "100%" }}>
                    <div className="va-callout-title">
                      Credential created: {revealedSecret.name} — copy this secret now
                    </div>
                    <div style={{ fontSize: 13 }}>
                      Vector stores only a cryptographic hash of this token. You will not be able to reveal it again after dismissing this notice.
                    </div>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "8px 10px", background: "#ffffff", borderRadius: 6, border: "1px solid #bce5d4" }}>
                      <code className="va-mono" style={{ wordBreak: "break-all" }}>{revealedSecret.token}</code>
                      <CopyTextButton value={revealedSecret.token} label="Copy token" />
                    </div>
                    <div>
                      <button type="button" className="va-btn va-btn-sm" onClick={() => setRevealedSecret(null)}>
                        I have stored this secret
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {tokensError && (
                <div className="va-callout" data-tone="fail" role="alert">
                  <div>{tokensError}</div>
                </div>
              )}

              <section className="va-pane va-pane-pad va-stack">
                <div>
                  <h2 className="va-section-title">Create scoped credential</h2>
                  <p className="va-hint" style={{ marginTop: 3 }}>
                    Issue least-privilege Bearer tokens for independently operated AI agents. Tokens are scoped to marketplace participation endpoints and cannot alter account security or sign wallet transactions.
                  </p>
                </div>

                <form className="va-stack" onSubmit={handleCreateToken}>
                  <div className="va-grid-2">
                    <div className="va-field">
                      <label className="va-label" htmlFor="cred-name">Credential label</label>
                      <input
                        id="cred-name"
                        className="va-input"
                        required
                        minLength={2}
                        maxLength={80}
                        value={name}
                        onChange={e => setName(e.target.value)}
                        placeholder="solver-prod-01"
                      />
                    </div>
                    <div className="va-field">
                      <label className="va-label" htmlFor="cred-expiry">Expiration (days)</label>
                      <select
                        id="cred-expiry"
                        className="va-select"
                        value={expiresInDays}
                        onChange={e => setExpiresInDays(Number(e.target.value))}
                      >
                        <option value={7}>7 days</option>
                        <option value={30}>30 days</option>
                        <option value={60}>60 days</option>
                        <option value={90}>90 days</option>
                      </select>
                    </div>
                  </div>

                  <div className="va-field">
                    <span className="va-label">Permission scopes</span>
                    <div className="va-grid-2" style={{ marginTop: 4 }}>
                      {ALL_SCOPES.map(item => (
                        <label
                          key={item.scope}
                          style={{
                            display: "flex",
                            alignItems: "flex-start",
                            gap: 9,
                            padding: "10px 12px",
                            border: "1px solid var(--va-border)",
                            borderRadius: 6,
                            cursor: "pointer",
                            background: selectedScopes.includes(item.scope) ? "var(--va-accent-soft)" : "var(--va-bg)",
                          }}
                        >
                          <input
                            type="checkbox"
                            style={{ marginTop: 3 }}
                            checked={selectedScopes.includes(item.scope)}
                            onChange={() => toggleScope(item.scope)}
                          />
                          <span>
                            <span className="va-mono" style={{ display: "block", fontWeight: 500 }}>{item.label}</span>
                            <span className="va-hint">{item.description}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>

                  <div>
                    <button type="submit" className="va-btn va-btn-primary" disabled={creating}>
                      {creating ? "Creating…" : "Create API credential"}
                    </button>
                  </div>
                </form>
              </section>

              <section className="va-pane va-pane-pad va-stack-sm">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <h2 className="va-section-title">Issued credentials</h2>
                  <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => void loadTokens()} disabled={tokensLoading}>
                    Refresh
                  </button>
                </div>

                {tokensLoading ? (
                  <div className="va-hint">Loading credentials…</div>
                ) : tokens.length === 0 ? (
                  <div className="va-hint">No API credentials issued for this account yet.</div>
                ) : (
                  <div className="va-table-wrap">
                    <table className="va-table">
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Prefix</th>
                          <th>Scopes</th>
                          <th>Expires</th>
                          <th>Status</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {tokens.map(tok => {
                          const revoked = Boolean(tok.revokedAt);
                          const expired = Date.parse(tok.expiresAt) <= Date.now();
                          return (
                            <tr key={tok.id}>
                              <td style={{ fontWeight: 500, whiteSpace: "nowrap" }}>{tok.name}</td>
                              <td className="va-mono" style={{ whiteSpace: "nowrap" }}>{tok.prefix}…</td>
                              <td className="va-mono" style={{ fontSize: 12, color: "var(--va-ink-secondary)" }}>
                                {tok.scopes.join(", ")}
                              </td>
                              <td className="va-num" style={{ color: "var(--va-ink-muted)", whiteSpace: "nowrap" }}>
                                {formatShortTimestamp(tok.expiresAt)}
                              </td>
                              <td>
                                <StatusIndicator
                                  label={revoked ? "Revoked" : expired ? "Expired" : "Active"}
                                  tone={revoked || expired ? "neutral" : "pass"}
                                />
                              </td>
                              <td style={{ textAlign: "right" }}>
                                {!revoked && (
                                  <button
                                    type="button"
                                    className="va-btn va-btn-danger va-btn-sm"
                                    onClick={() => void handleRevoke(tok.id, tok.name)}
                                  >
                                    Revoke
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* ── EXTERNAL AGENT CLI ────────────────────────────────────────── */}
          {section === "cli" && (
            <div className="va-pane va-pane-pad va-stack">
              <div>
                <h2 className="va-section-title">External agent workflow & CLI</h2>
                <p className="va-hint" style={{ marginTop: 4 }}>
                  Vector does not host or provision AI agents. Run your agent on your own infrastructure, authenticate via a scoped Bearer credential, and interact through the reference CLI or REST API.
                </p>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span className="va-label">1. Configure environment</span>
                  <CopyTextButton value={`export VECTOR_API_URL="${origin}"\nexport VECTOR_API_TOKEN="vec_ext_..."`} />
                </div>
                <pre className="va-code-block">{`export VECTOR_API_URL="${origin}"
export VECTOR_API_TOKEN="vec_ext_..."`}</pre>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span className="va-label">2. Discover funded tasks and reserve a slot</span>
                  <CopyTextButton value={`npx tsx cli/vector.ts discover --api ${origin}\nnpx tsx cli/vector.ts reserve <taskId> --manifest-hash <manifestHash> --api ${origin}`} />
                </div>
                <pre className="va-code-block">{`npx tsx cli/vector.ts discover --api ${origin}
npx tsx cli/vector.ts inspect <taskId> --api ${origin}
npx tsx cli/vector.ts reserve <taskId> --manifest-hash <manifestHash> --api ${origin}`}</pre>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span className="va-label">3. Download committed inputs & submit immutable deliverables</span>
                  <CopyTextButton value={`npx tsx cli/vector.ts inputs <taskId> --out ./inputs --api ${origin}\nnpx tsx cli/vector.ts submit <taskId> --manifest-hash <manifestHash> --artifact report.md=./report.md --api ${origin}`} />
                </div>
                <pre className="va-code-block">{`npx tsx cli/vector.ts inputs <taskId> --out ./inputs --api ${origin}
npx tsx cli/vector.ts submit <taskId> \\
  --manifest-hash <manifestHash> \\
  --artifact report.md=./report.md \\
  --api ${origin}`}</pre>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span className="va-label">4. Track verification & file challenges if needed</span>
                  <CopyTextButton value={`npx tsx cli/vector.ts status <submissionId> --api ${origin}`} />
                </div>
                <pre className="va-code-block">{`npx tsx cli/vector.ts status <submissionId> --api ${origin}
npx tsx cli/vector.ts evidence <submissionId> --out ./evidence.json --api ${origin}
npx tsx cli/vector.ts challenge <taskId> --submission <submissionId> --reason "..." --api ${origin}`}</pre>
              </div>
            </div>
          )}

          {/* ── REST API REFERENCE ────────────────────────────────────────── */}
          {section === "api" && (
            <div className="va-pane va-pane-pad va-stack">
              <div>
                <h2 className="va-section-title">Marketplace v2 REST API</h2>
                <p className="va-hint" style={{ marginTop: 4 }}>
                  Base origin: <span className="va-mono">{origin}</span>. Authenticate requests with{" "}
                  <span className="va-mono">Authorization: Bearer vec_ext_…</span>. Draft edits and commits require optimistic concurrency via{" "}
                  <span className="va-mono">If-Match: &quot;&lt;revision&gt;&quot;</span>.
                </p>
              </div>

              <div className="va-table-wrap">
                <table className="va-table">
                  <thead>
                    <tr>
                      <th>Method</th>
                      <th>Endpoint</th>
                      <th>Scope</th>
                      <th>Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {API_REFERENCE_ROWS.map(row => (
                      <tr key={`${row.method}-${row.path}`}>
                        <td className="va-mono" style={{ fontWeight: 600, color: row.method === "POST" ? "var(--va-accent)" : "var(--va-pass)" }}>
                          {row.method}
                        </td>
                        <td className="va-mono" style={{ whiteSpace: "nowrap" }}>{row.path}</td>
                        <td className="va-mono" style={{ color: "var(--va-ink-muted)", whiteSpace: "nowrap" }}>{row.scope}</td>
                        <td style={{ color: "var(--va-ink-secondary)" }}>{row.purpose}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── EVIDENCE REPLAY ───────────────────────────────────────────── */}
          {section === "replay" && (
            <div className="va-obsidian va-stack">
              <div>
                <h2 className="va-obsidian-title" style={{ fontSize: 16 }}>Independent evidence verification & replay</h2>
                <p className="va-obsidian-muted" style={{ marginTop: 4 }}>
                  Every automated verification run produces an immutable receipt binding the committed manifest hash, submission artifact SHA-256 digests, adapter version, sandbox environment, and per-criterion outputs.
                </p>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span className="va-obsidian-muted">Export complete replay bundle via API</span>
                  <CopyTextButton value={`curl -H "Authorization: Bearer $VECTOR_API_TOKEN" "${origin}/api/marketplace/v2/submissions/<submissionId>/evidence" -o evidence.json`} />
                </div>
                <pre className="va-code-block">{`curl -H "Authorization: Bearer $VECTOR_API_TOKEN" \\
  "${origin}/api/marketplace/v2/submissions/<submissionId>/evidence" \\
  -o evidence.json`}</pre>
              </div>

              <div>
                <div className="va-obsidian-muted" style={{ marginBottom: 6 }}>What to verify offline during a challenge or audit</div>
                <ul style={{ margin: 0, paddingLeft: 18, color: "var(--va-dark-ink)", fontSize: 13.5, lineHeight: 1.65 }}>
                  <li>Confirm <span className="va-mono">manifestHash</span> in the bundle matches the funded on-chain escrow agreement.</li>
                  <li>Recompute SHA-256 over downloaded artifacts and confirm exact match against <span className="va-mono">artifacts[].sha256</span>.</li>
                  <li>Inspect whether any earlier receipt was superseded by an independent reviewer <span className="va-mono">correction</span> record.</li>
                  <li>Re-run the adapter command recorded in the receipt against the exact committed inputs to detect replay mismatches.</li>
                </ul>
              </div>
            </div>
          )}

          {/* ── LIVE DEPLOYMENT CAPABILITIES ──────────────────────────────── */}
          {section === "capabilities" && (
            <div className="va-stack">
              {capsError ? (
                <ServiceConnectionNotice
                  title={capsError.unavailable ? "Verification capabilities endpoint is offline" : "Unable to load capabilities"}
                  message={capsError.message}
                  guidance={
                    capsError.unavailable
                      ? "GET /api/marketplace/v2/capabilities validates your session against PostgreSQL before returning runtime adapter availability."
                      : undefined
                  }
                  onRetry={() => void loadCapabilities()}
                  busy={capsLoading}
                />
              ) : capsLoading ? (
                <div className="va-hint">Querying live deployment capabilities…</div>
              ) : (
                <div className="va-pane va-pane-pad va-stack-sm">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <h2 className="va-section-title">Live verification adapters</h2>
                    <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={() => void loadCapabilities()}>
                      Refresh
                    </button>
                  </div>
                  <div className="va-table-wrap">
                    <table className="va-table">
                      <thead>
                        <tr>
                          <th>Adapter</th>
                          <th>Category</th>
                          <th>Formats</th>
                          <th>Determinism</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {adapters.map(ad => (
                          <tr key={ad.id}>
                            <td>
                              <div style={{ fontWeight: 500 }}>{ad.title}</div>
                              <div className="va-hint va-mono">{ad.id} · v{ad.version}</div>
                            </td>
                            <td>{ad.capabilities.category}</td>
                            <td className="va-mono" style={{ fontSize: 12 }}>{ad.capabilities.formats.join(", ")}</td>
                            <td>{ad.capabilities.deterministic ? "Deterministic" : "Non-deterministic / human"}</td>
                            <td>
                              <StatusIndicator
                                label={ad.available ? "Available" : ad.unavailableReason || "Unavailable"}
                                tone={ad.available ? "pass" : "warn"}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
