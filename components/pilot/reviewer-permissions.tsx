"use client";

import { useEffect, useState, type FormEvent } from "react";
import { jsonBody, pilotRequest } from "../../lib/pilot-client";

type Grant = { userId: string; email: string; grantedBy: string; grantedAt: string; revokedBy?: string; revokedAt?: string };

function listGrants(signal?: AbortSignal) {
  return pilotRequest<{ grants: Grant[] }>("/admin/reviewers", { signal });
}

export function ReviewerPermissions() {
  const [grants, setGrants] = useState<Grant[]>([]);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    listGrants(controller.signal).then(result => setGrants(result.grants)).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Reviewer permissions could not be loaded.");
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  async function changeGrant(userId?: string) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      if (userId) await pilotRequest(`/admin/reviewers/${encodeURIComponent(userId)}`, { ...jsonBody({}), method: "DELETE" });
      else {
        await pilotRequest("/admin/reviewers", jsonBody({ email }));
        setEmail("");
      }
      setNotice(userId ? "Reviewer permission revoked." : "Reviewer permission granted.");
      setGrants((await listGrants()).grants);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Reviewer permissions could not be updated.");
    } finally {
      setBusy(false);
    }
  }

  function grant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void changeGrant();
  }

  return <section className="vp-panel vp-token-panel" aria-labelledby="vp-reviewer-permissions">
    <h2 id="vp-reviewer-permissions">Reviewer permissions</h2>
    <p className="vp-muted">Grant access to a verified member. A task must appoint the reviewer under its committed policy.</p>
    {notice && <p role="status">{notice}</p>}
    {error && <p className="vp-error" role="alert">{error}</p>}
    <form className="vp-token-create" onSubmit={grant}>
      <label className="vp-field">Reviewer account email<input type="email" value={email} onChange={event => setEmail(event.target.value)} required /></label>
      <button className="vp-button-secondary" disabled={busy}>Grant reviewer permission</button>
    </form>
    <div className="vp-token-list" aria-busy={busy}>{grants.map((item, index) => <div className="vp-token-row" key={`${item.userId}-${index}`}>
      <div><strong>{item.email}</strong><span>Granted {new Date(item.grantedAt).toLocaleString()}</span></div>
      {item.revokedAt ? <span>Revoked {new Date(item.revokedAt).toLocaleString()}</span>
        : <button type="button" className="vp-button-danger" aria-label={`Revoke reviewer permission for ${item.email}`} disabled={busy} onClick={() => void changeGrant(item.userId)}>Revoke permission</button>}
    </div>)}</div>
  </section>;
}
