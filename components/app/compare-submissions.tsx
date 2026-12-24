"use client";

import React, { useState } from "react";
import type { AuditDecision, CandidateView, CriterionOutcomeView, ReviewView } from "@/lib/app-data/types";
import { formatShortTimestamp, participantName, truncateHash } from "@/lib/app-data/selectors";
import { formatBytes } from "@/lib/app-data/work";
import { CriterionStatusLabel, StatusIndicator } from "./status-primitives";

export function EligibilityLabel({ value }: { value: CandidateView["eligibility"] }) {
  return value === "eligible" ? <StatusIndicator label="Meets every requirement" tone="pass" />
    : value === "ineligible" ? <StatusIndicator label="Fails a requirement" tone="fail" /> : <StatusIndicator label="Not decided yet" tone="warn" />;
}

const KINDS: Record<string, string> = {
  nomination: "Sponsor chose the winner", "sponsor-assessment": "Sponsor decided", "reviewer-assessment": "Reviewer decided", challenge: "Challenge opened", counterargument: "Sponsor answered",
  ruling: "Reviewer ruled", "verification-correction": "Reviewer corrected the checks", "verification-retry": "Checks requested again", resolution: "Result frozen",
};

/** Every recorded decision in order. */
export function DecisionHistory({ review, decisions }: { review: ReviewView; decisions: AuditDecision[] }) {
  /** A decision is about a submission (and one of its requirements), a challenge, or the frozen result. */
  const about = ({ kind, subject }: AuditDecision) => {
    if (kind === "resolution") return <span className="va-mono">{truncateHash(subject, 10, 4)}</span>;
    if (["challenge", "counterargument", "ruling"].includes(kind)) return <span>Challenge <span className="va-mono">{subject.slice(0, 8)}</span></span>;
    const requirement = subject.split("/")[1];
    return <span>{participantName(review, subject.slice(0, 36))}{requirement && <>: {review.criteria.find(item => item.id === requirement)?.description ?? requirement}</>}</span>;
  };
  return (
    <section className="va-pane va-pane-pad va-stack-sm">
      <h2 className="va-section-title">Decisions so far</h2>
      <div className="va-table-wrap">
        <table className="va-table va-table-stack">
          <thead><tr><th scope="col">When</th><th scope="col">Decision</th><th scope="col">About</th><th scope="col">Result</th><th scope="col">Reason</th></tr></thead>
          <tbody>
            {decisions.map((item, index) => (
              <tr key={index}>
                <td data-label="When" className="va-num" style={{ whiteSpace: "nowrap", color: "var(--va-ink-muted)" }}><span>{formatShortTimestamp(item.at)}</span></td>
                <td data-label="Decision"><span>{KINDS[item.kind] ?? item.kind}</span></td>
                <td data-label="About">{about(item)}</td>
                <td data-label="Result"><span>{item.outcome || "—"}</span></td>
                <td data-label="Reason" style={{ color: "var(--va-ink-secondary)" }}><span>{item.reason || "—"}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Delivery({ items }: { items: ReviewView["deliveries"][string] }) {
  return <div>{items.map(item => (
    <div key={item.name} style={{ overflowWrap: "anywhere" }}>
      {item.change ? `Files: ${(["added", "modified", "deleted"] as const).filter(kind => item.change![kind]).map(kind => `${item.change![kind]} ${kind}`).join(", ")}` : <><span className="va-mono">{item.name}</span> <span className="va-hint">{formatBytes(item.sizeBytes)}</span></>}
    </div>
  ))}</div>;
}

/** Every participant's latest submission against every requirement, side by side. */
export function CompareSubmissions({ review, onOpen }: { review: ReviewView; onOpen: (id: string) => void }) {
  const { selection, candidates } = review;
  const winner = review.resolution?.winner ?? review.current?.winner ?? null;
  const rule = selection.method === "first-valid" ? "The first submission that meets every requirement wins."
    : selection.method === "best-measured" ? `The ${selection.direction === "min" ? "lowest" : "highest"} result for ${selection.metric} wins, among submissions that meet every requirement.`
      : review.role === "sponsor" ? "You choose the winner among submissions that meet every requirement." : "The sponsor chooses the winner among submissions that meet every requirement.";
  return (
    <section className="va-pane va-pane-pad va-stack-sm">
      <div>
        <h2 className="va-section-title">{candidates.length > 1 ? "Compare submissions" : "Result by requirement"}</h2>
        <div className="va-hint">{rule}{selection.rules && <>{review.role === "sponsor" ? " Your rules: " : " The sponsor's rules: "}{selection.rules}</>}</div>
      </div>
      {candidates.length === 0 ? <div className="va-hint">Nobody has submitted yet.</div> : (
        <div className="va-table-wrap" tabIndex={0} role="region" aria-label="Submissions by requirement">
          <table className="va-table va-compare va-table-stack">
            <thead>
              <tr>
                <th scope="col">Submission</th>
                {review.criteria.map(item => <th key={item.id} scope="col"><span className="va-compare-need">{item.description}</span></th>)}
                <th scope="col">Delivered</th>
                <th scope="col">Sent</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map(entry => (
                <tr key={entry.id} data-selected={entry.id === winner}>
                  <th scope="row">
                    <button type="button" className="va-link" onClick={() => onOpen(entry.id)}>{participantName(review, entry.id)}</button>
                    <div><EligibilityLabel value={entry.eligibility} /></div>
                    {entry.id === winner && <div className="va-hint">{review.resolution ? "Winner" : review.nomination?.id === entry.id && !review.nomination.superseded ? "Chosen by the sponsor" : "Leads under the current results"}</div>}
                  </th>
                  {review.criteria.map(item => {
                    const outcome = entry.outcomes.find(result => result.criterion === item.id);
                    return (
                      <td key={item.id} data-label={item.description}>
                        <CriterionStatusLabel status={outcome?.status ?? "not-evaluated"} />
                        {selection.metric === item.id && outcome?.metric !== undefined && <div className="va-num" style={{ marginTop: 2 }}>Result: <strong>{outcome.metric.toLocaleString("en-US", { maximumFractionDigits: 6 })}</strong></div>}
                        {outcome?.source === "reviewer" && <div className="va-hint">Decided by a reviewer</div>}
                      </td>
                    );
                  })}
                  <td data-label="Delivered"><Delivery items={review.deliveries[entry.id] ?? []} /></td>
                  <td data-label="Sent" className="va-num" style={{ whiteSpace: "nowrap" }}><span>{formatShortTimestamp(entry.at)}</span>{(entry.revision ?? 1) > 1 && <div className="va-hint">Submission {entry.revision}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Whether the caller decides this requirement for this submission now. */
export function mayJudge(review: ReviewView, outcome: CriterionOutcomeView | null) {
  return review.actions.assessIndependently ? outcome?.status === "pending-human-review" : review.actions.assess && outcome?.status === "pending-human-review" && !outcome.escalated;
}

/** The decision on one requirement, next to the work it is about. It cannot be changed afterwards. */
export function Judgment({ name, about, busy, onRecord }: { name: string; about: string; busy: boolean; onRecord: (outcome: "passed" | "failed", reason: string) => Promise<void> }) {
  const [outcome, setOutcome] = useState<"passed" | "failed" | null>(null);
  const [reason, setReason] = useState("");
  return (
    <form className="va-stack-sm" style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid var(--va-border)" }} onSubmit={event => { event.preventDefault(); if (outcome) void onRecord(outcome, reason); }}>
      <div className="va-segmented" role="group" aria-label={`Does ${name} meet this requirement?`} style={{ alignSelf: "flex-start" }}>
        {(["passed", "failed"] as const).map(value => (
          <button key={value} type="button" className="va-seg-btn" data-active={outcome === value} aria-pressed={outcome === value} onClick={() => setOutcome(value)}>{value === "passed" ? "Meets it" : "Does not meet it"}</button>
        ))}
      </div>
      <div className="va-field">
        <label className="va-label" htmlFor={`reason-${about}`}>Why? The participant reads this.</label>
        <textarea id={`reason-${about}`} className="va-textarea" rows={3} required minLength={12} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} />
      </div>
      <div className="va-actions-row">
        <button type="submit" className="va-btn va-btn-primary" disabled={busy || !outcome}>Record decision</button>
        <span className="va-hint">You cannot change it afterwards.</span>
      </div>
    </form>
  );
}
