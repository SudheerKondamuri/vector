"use client";

import Link from "next/link";
import React, { useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import type { ChangeRequest, DiscoveryCriterion, Revision } from "@/lib/app-data/types";
import { formatShortTimestamp } from "@/lib/app-data/selectors";

/** What the sponsor asked a participant to change. */
export function ChangeRequestNote({ request, own }: { request: ChangeRequest; own: boolean }) {
  return (
    <div className="va-callout" data-tone={own ? "accent" : "neutral"}>
      <div>
        <div className="va-callout-title">{own ? "The sponsor asked you for changes" : "Changes requested"}</div>
        <div style={{ whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{request.message}</div>
        <div className="va-hint" style={{ marginTop: 4 }}>{formatShortTimestamp(request.createdAt)}{request.criteria.length > 0 && <> · about <span className="va-mono">{request.criteria.join(", ")}</span></>}</div>
      </div>
    </div>
  );
}

/** The numbered submissions of one participant. Shown when there is more than one, or when the sponsor can still ask for another. */
export function Revisions({ taskId, open, revisions, maxRevisions, shown, own, mayRequest, criteria, onShow, onRequested }: {
  taskId: string; /** The task takes another submission in place of the latest one. */ open: boolean; revisions: Revision[]; maxRevisions: number; shown: string; own: boolean; mayRequest: boolean; criteria: DiscoveryCriterion[];
  onShow: (id: string) => void; onRequested: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState("");
  const [about, setAbout] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const current = revisions[revisions.length - 1];
  const item = revisions.find(revision => revision.id === shown) ?? current;
  if (!current || maxRevisions === 1) return null;
  const left = maxRevisions - current.revision;

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSending(true);
    try {
      await vectorApi.requestChanges(taskId, { submissionId: current.id, message, criteria: about });
      setAsking(false); setMessage(""); setAbout([]);
      onRequested();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The request could not be sent.");
    } finally { setSending(false); }
  };

  return (
    <div className="va-stack-sm">
      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        {revisions.length > 1 && (
          <div className="va-segmented" role="group" aria-label="Submissions of this participant">
            {revisions.map(revision => (
              <button key={revision.id} type="button" className="va-seg-btn" data-active={revision.id === item.id} aria-pressed={revision.id === item.id} onClick={() => onShow(revision.id)}>
                Submission {revision.revision}{revision.id === current.id ? " (latest)" : ""}
              </button>
            ))}
          </div>
        )}
        <span className="va-hint">Submission {item.revision}, sent {formatShortTimestamp(item.createdAt)}. {open && left > 0 ? `${left} more possible until the deadline.` : "No more are possible."}</span>
        {mayRequest && left > 0 && !current.changeRequest && !asking && item.id === current.id && <button type="button" className="va-btn va-btn-sm" onClick={() => setAsking(true)}>Request changes</button>}
        {own && open && left > 0 && <Link href={`/explore?task=${encodeURIComponent(taskId)}`} className="va-btn va-btn-sm">Submit again</Link>}
      </div>
      {item.id !== current.id && <div className="va-callout" data-tone="warn"><div>This submission was replaced. It stays on record, but only the latest one can win.</div></div>}
      {item.changeRequest && <ChangeRequestNote request={item.changeRequest} own={own} />}
      {asking && (
        <form onSubmit={send} className="va-pane va-pane-pad va-stack-sm">
          <h2 className="va-section-title">Request changes</h2>
          <div className="va-field">
            <label className="va-label" htmlFor="change-message">What should this participant change?</label>
            <textarea id="change-message" className="va-textarea" required minLength={12} maxLength={4000} rows={4} value={message} onChange={event => setMessage(event.target.value)} />
            <span className="va-hint">Only this participant, you and the reviewers can read it. You can ask once for each submission.</span>
          </div>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="va-label">About which requirements? (optional)</legend>
            {criteria.map(criterion => (
              <label key={criterion.id} className="va-check-toggle">
                <input type="checkbox" checked={about.includes(criterion.id)} onChange={event => setAbout(event.target.checked ? [...about, criterion.id] : about.filter(id => id !== criterion.id))} />
                <span>{criterion.description}</span>
              </label>
            ))}
          </fieldset>
          {error && <div className="va-callout" data-tone="fail" role="alert"><div>{error}</div></div>}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="submit" className="va-btn va-btn-primary" disabled={sending}>{sending ? "Sending…" : "Send request"}</button>
            <button type="button" className="va-btn" disabled={sending} onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
