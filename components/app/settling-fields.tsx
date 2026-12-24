"use client";

import React, { useState } from "react";
import type { AgreementDraft, ReviewerOption } from "@/lib/app-data/types";
import { agreementPolicies, settlementLane } from "@/lib/competitive/policies";

/** Who can settle the outcome: two reviewers, or nobody besides the automatic checks where the task and the deployment allow it. */
export function SettlingFields({ draft, reviewers, attestor, disabled, onChange }: {
  draft: AgreementDraft; reviewers: ReviewerOption[]; attestor: string | null; disabled: boolean;
  onChange: (value: { primaryReviewerId: string; backupReviewerId: string }) => void;
}) {
  const { primaryReviewerId: primary = "", backupReviewerId: backup = "" } = draft;
  const people = settlementLane(draft) === "judgment";
  const optional = !people && attestor !== null;
  const [asked, setAsked] = useState(false);
  const reviewed = !optional || asked || Boolean(primary || backup);
  const pick = (id: string, label: string, value: string, other: string, choose: (next: string) => void) => (
    <div className="va-field">
      <label className="va-label" htmlFor={id}>{label}</label>
      <select id={id} className="va-select" value={value} onChange={event => choose(event.target.value)}>
        <option value="">Choose…</option>
        {reviewers.map(item => <option key={item.id} value={item.id} disabled={item.id === other}>{item.name}{item.walletLinked ? "" : " (no wallet in use, so cannot accept)"}</option>)}
      </select>
    </div>
  );
  return (
    <fieldset className="va-fieldset" disabled={disabled}>
      <legend className="va-label">Reviewers</legend>
      {optional ? (
        <>
          <label className="va-choice">
            <input type="radio" name="reviewers" checked={!reviewed} onChange={() => { setAsked(false); onChange({ primaryReviewerId: "", backupReviewerId: "" }); }} />
            <span><span>No reviewers</span><span className="va-hint" style={{ display: "block" }}>The automatic checks decide. If somebody contests a result, the check runs once more, and that result stands.</span></span>
          </label>
          <label className="va-choice">
            <input type="radio" name="reviewers" checked={reviewed} onChange={() => setAsked(true)} />
            <span><span>Two reviewers</span><span className="va-hint" style={{ display: "block" }}>They can rule on contested results and settle at once. Both must accept before you can fund the task.</span></span>
          </label>
        </>
      ) : (
        <div className="va-hint" style={{ maxWidth: "68ch" }}>
          {people ? "People decide part of this task, so somebody independent must be able to rule when a participant contests a decision." : "Two reviewers sign the outcome of this task."} Both must accept before you can fund it.
        </div>
      )}
      {reviewed && (
        <div className="va-grid-2">
          {pick("draft-primary", "First reviewer", primary, backup, next => onChange({ primaryReviewerId: next, backupReviewerId: backup }))}
          {pick("draft-backup", "Second reviewer, if the first does not act", backup, primary, next => onChange({ primaryReviewerId: primary, backupReviewerId: next }))}
        </div>
      )}
      {reviewed && reviewers.length < 2 && !disabled && (
        <div className="va-callout" data-tone="warn"><div>Fewer than two people can review here at the moment. An administrator can grant reviewer access.</div></div>
      )}
    </fieldset>
  );
}

/** What the agreement will say about payment, worded by the same code that seals it. */
export function PaymentTerms({ draft, attestor }: { draft: AgreementDraft; attestor: string | null }) {
  if (!draft.criteria?.length || !draft.selection || !Number.isFinite(Date.parse(draft.submissionDeadline ?? "")) || !draft.reviewHours || !draft.challengeHours) return null;
  const { settlement, fallback } = agreementPolicies(draft as unknown as Parameters<typeof agreementPolicies>[0], { version: 4, attestor });
  return (
    <details className="va-details">
      <summary>What the agreement will say about payment</summary>
      <div className="va-stack-sm" style={{ maxWidth: "72ch" }}>
        <p style={{ margin: 0 }}>{settlement.summary}</p>
        <p style={{ margin: 0 }}>{fallback.summary}</p>
        <ul className="va-hint" style={{ margin: 0, paddingLeft: 18 }}>{fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul>
      </div>
    </details>
  );
}
