"use client";

import React, { useCallback, useEffect, useState } from "react";
import { isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import { formatRelativeTime, formatShortTimestamp, truncateHash } from "@/lib/app-data/selectors";
import type { OperationPart, ReviewerGrantRecord } from "@/lib/app-data/types";
import { useVectorApp } from "./app-provider";
import { Commands, CopyTextButton, ServiceConnectionNotice, StatusIndicator } from "./status-primitives";

const said = (error: unknown, otherwise: string) => error instanceof Error ? error.message : otherwise;

function Problem({ part }: { part: OperationPart }) {
  return (
    <li className="va-stack-sm">
      <div className="va-problem-head">
        <StatusIndicator label={part.name} tone="warn" />
        {part.at && <time className="va-hint va-num" dateTime={part.at} title={formatShortTimestamp(part.at)}>{formatRelativeTime(part.at)}</time>}
      </div>
      <p>{part.text}</p>
      {part.tasks && <ul className="va-bullets">{part.tasks.map(({ id, note }) => <li key={id}><span className="va-mono">{id}</span>{note && <div className="va-hint">{note}</div>}</li>)}</ul>}
      {part.todo && <p><strong>What to do:</strong> {part.todo}</p>}
      {part.commands && part.commands.length > 0 && <Commands title="On the server, with Docker Compose" value={part.commands.join("\n")} />}
    </li>
  );
}

function Parts({ parts }: { parts: OperationPart[] }) {
  return (
    <dl className="va-facts">
      {parts.map(part => (
        <React.Fragment key={part.name}>
          <dt>{part.name}</dt>
          <dd>{part.text}{part.at && part.state === "ok" && <span className="va-hint va-num" title={formatShortTimestamp(part.at)}> {formatRelativeTime(part.at)}</span>}
            {part.state === "off" && part.commands?.map(command => <div key={command} style={{ marginTop: 4 }}><CopyTextButton value={command} displayValue={command} /></div>)}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** Whether every part of the deployment works, and what to do about those that do not. */
function ServerStatus({ onCount }: { onCount: (problems: number) => void }) {
  const [status, setStatus] = useState<{ checkedAt: string; parts: OperationPart[] } | null>(null);
  const [error, setError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const load = useCallback(async () => {
    try {
      const next = await vectorApi.operations();
      setStatus(next);
      setError(null);
      onCount(next.parts.filter(part => part.state === "attention").length);
    } catch (err) { setError({ message: said(err, "The status could not be read."), unavailable: isServiceUnavailableError(err) }); }
  }, [onCount]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (error) return <ServiceConnectionNotice title={error.unavailable ? "The database or the server does not answer" : "The status could not be read"} message={error.message} onRetry={() => void load()}
    guidance={error.unavailable ? "On the server, “docker compose ps” shows what is running, and “docker compose logs --tail 50 web db” why something is not." : undefined} />;
  if (!status) return <p className="va-hint" role="status">Looking at every part of the server…</p>;
  const of = (state: OperationPart["state"]) => status.parts.filter(part => part.state === state);
  const problems = of("attention");
  return (
    <section className="va-stack" aria-labelledby="server-status">
      <div className="va-problem-head">
        <h2 id="server-status" className="va-section-title">{!problems.length ? "Everything that is set up works" : problems.length === 1 ? "One thing needs attention" : `${problems.length} things need attention`}</h2>
        <span className="va-hint va-num">Checked {formatShortTimestamp(status.checkedAt)}</span>
      </div>
      {problems.length > 0 && <ul className="va-problems">{problems.map(part => <Problem key={`${part.name} ${part.text}`} part={part} />)}</ul>}
      {problems.length > 0 && <h3 className="va-section-title">Works</h3>}
      <Parts parts={of("ok")} />
      {of("off").length > 0 && <>
        <h3 className="va-section-title">Not set up, or not known</h3>
        <Parts parts={of("off")} />
      </>}
      <details className="va-details">
        <summary>Somebody sends you an error with a reference</summary>
        <p>When something unexpected goes wrong, the message ends with a reference such as 1a2b3c4d. The server writes down what happened under the same reference.</p>
        <Commands title="On the server, with Docker Compose" value="docker compose logs --no-log-prefix | grep 1a2b3c4d" />
      </details>
    </section>
  );
}

/** Who may be named as an independent reviewer. */
function Reviewers() {
  const { notify } = useVectorApp();
  const [grants, setGrants] = useState<ReviewerGrantRecord[]>([]);
  const [email, setEmail] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setGrants((await vectorApi.listReviewerGrants()).grants); } catch (err) { setError(said(err, "The reviewers could not be loaded.")); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const run = async (work: () => Promise<void>, done: string) => {
    setBusy(true);
    setError(null);
    try { await work(); notify(done); setAsked(null); await load(); }
    catch (err) { setError(said(err, "That did not work.")); }
    finally { setBusy(false); }
  };
  const active = grants.filter(grant => !grant.revokedAt);
  return (
    <section className="va-pane va-pane-pad va-stack">
      <div>
        <h2 className="va-section-title">Independent reviewers</h2>
        <p className="va-hint" style={{ margin: "3px 0 0" }}>Sponsors can name these people to decide disputes. Allow only people you trust to judge fairly: a reviewer can decide where a reward goes.</p>
      </div>
      {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
      {active.length > 0 && (
        <ul className="va-item-list">
          {active.map(grant => (
            <li key={`${grant.userId} ${grant.grantedAt}`} style={{ flexWrap: "wrap" }}>
              <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>{grant.email ?? "Closed account"}<div className="va-hint">Since {formatShortTimestamp(grant.grantedAt)}</div></div>
              {asked !== grant.userId && <button type="button" className="va-btn va-btn-sm" disabled={busy} aria-label={`Remove ${grant.email} as a reviewer`} onClick={() => setAsked(grant.userId)}>Remove</button>}
              {asked === grant.userId && (
                <div className="va-stack-sm" style={{ flexBasis: "100%" }}>
                  <p className="va-hint" style={{ margin: 0 }}>They can no longer decide anything, not even in tasks that already name them. In those, only the other reviewer is left.</p>
                  <div className="va-actions-row">
                    <button type="button" className="va-btn va-btn-danger va-btn-sm" disabled={busy} onClick={() => void run(() => vectorApi.revokeReviewer(grant.userId), "The reviewer was removed.")}>Remove this reviewer</button>
                    <button type="button" className="va-btn va-btn-sm" disabled={busy} onClick={() => setAsked(null)}>Keep</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={event => { event.preventDefault(); void run(async () => { await vectorApi.grantReviewer(email.trim()); setEmail(""); }, "They can be named as a reviewer now."); }}>
        <label className="va-label" htmlFor="admin-grant-email">Email of the account to allow</label>
        <div className="va-inline-form">
          <input id="admin-grant-email" type="email" className="va-input" required value={email} onChange={event => setEmail(event.target.value)} />
          <button type="submit" className="va-btn" disabled={busy}>Allow</button>
        </div>
      </form>
    </section>
  );
}

function Invitations() {
  const { notify } = useVectorApp();
  const [email, setEmail] = useState("");
  const [last, setLast] = useState<{ email: string; token: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invite = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await vectorApi.createInvitation(email.trim());
      setLast(created);
      setEmail("");
      notify(`${created.email} is invited.`);
    } catch (err) { setError(said(err, "The invitation could not be created.")); }
    finally { setBusy(false); }
  };
  const link = last && `${window.location.origin}/workspace?invite=${last.token}`;
  return (
    <section className="va-pane va-pane-pad va-stack-sm">
      <h2 className="va-section-title">Invite somebody</h2>
      <p className="va-hint" style={{ margin: 0 }}>They get an email with a link to create an account. It works once, for 7 days.</p>
      {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
      <form onSubmit={invite}>
        <label className="va-label" htmlFor="admin-invite-email">Email address</label>
        <div className="va-inline-form">
          <input id="admin-invite-email" type="email" className="va-input" required value={email} onChange={event => setEmail(event.target.value)} />
          <button type="submit" className="va-btn" disabled={busy}>Invite</button>
        </div>
      </form>
      {last && link && (
        <div className="va-callout" data-tone="pass">
          <div className="va-stack-sm">
            <div className="va-callout-title">{last.email} is invited</div>
            <div>You can also send the link yourself. This is the only time it is shown.</div>
            <CopyTextButton value={link} displayValue={`${window.location.origin}/workspace?invite=${truncateHash(last.token, 8, 4)}`} label="Copy link" />
          </div>
        </div>
      )}
    </section>
  );
}

export function AdministrationPanel({ onCount }: { onCount: (problems: number) => void }) {
  return (
    <div className="va-split-wide">
      <ServerStatus onCount={onCount} />
      <div className="va-stack">
        <Reviewers />
        <Invitations />
      </div>
    </div>
  );
}
