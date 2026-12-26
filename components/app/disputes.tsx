"use client";

import { useId, useState } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { contestable, formatShortTimestamp, participantName } from "@/lib/app-data/selectors";
import type { CorrectionBasis, DisputeRecord, ReviewView, VerificationCorrection } from "@/lib/app-data/types";
import { StatusIndicator } from "./status-primitives";

interface Props { taskId: string; review: ReviewView; busy: boolean; act: (action: () => Promise<unknown>, done: string) => void }

/** Why a reviewer sets evidence aside. The record keeps it next to their reason. */
const BASES: Record<CorrectionBasis, string> = {
  "replay-mismatch": "Repeating the check gives another result",
  "environment-defect": "The check ran in a wrong or incomplete environment",
  "adapter-defect": "The check itself works wrongly",
  "infrastructure-defect": "The server failed while the check ran",
};

export const correctionText = ({ disposition, basis }: Pick<VerificationCorrection, "disposition" | "basis">) =>
  `${disposition === "re-execute" ? "Checked again" : "Left without a result"}: ${basis === "contested-result" ? "the participant contested the result" : BASES[basis].replace(/^./, first => first.toLowerCase())}.`;

/** What a challenge is about, in words. */
export function contested(review: ReviewView, dispute: DisputeRecord) {
  const requirement = (id: string | null) => review.criteria.find(item => item.id === id)?.description || id;
  if (dispute.kind === "selection") return "The choice of the winner";
  return dispute.kind === "eligibility" ? `${participantName(review, dispute.targetSubmissionId!)}: ${requirement(dispute.targetCriterion)}` : `${participantName(review, dispute.submissionId)}: ${requirement(dispute.criterion)}`;
}

function BasisField({ value, onChange }: { value: CorrectionBasis | ""; onChange: (value: CorrectionBasis) => void }) {
  const id = useId();
  return (
    <div className="va-field">
      <label className="va-label" htmlFor={id}>What is wrong with the evidence</label>
      <select id={id} className="va-select" required value={value} onChange={event => onChange(event.target.value as CorrectionBasis)}>
        <option value="" disabled>Choose…</option>
        {Object.entries(BASES).map(([basis, text]) => <option key={basis} value={basis}>{text}</option>)}
      </select>
    </div>
  );
}

function ReasonField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  return (
    <div className="va-field">
      <label className="va-label" htmlFor={id}>{label}</label>
      <textarea id={id} className="va-textarea" rows={3} required minLength={12} maxLength={2000} value={value} onChange={event => onChange(event.target.value)} />
    </div>
  );
}

function Ruling({ taskId, review, dispute, busy, act }: Props & { dispute: DisputeRecord }) {
  const [outcome, setOutcome] = useState<"dismissed" | "upheld" | null>(null);
  const [basis, setBasis] = useState<CorrectionBasis | "">("");
  const [reason, setReason] = useState("");
  /** Nobody can decide the result of an automatic check. Upholding has it repeated. */
  const repeats = dispute.kind === "rejection" && review.criteria.find(item => item.id === dispute.criterion)?.method !== "sponsor-review@1";
  const final = dispute.upholdable === false;
  const effect = final
    ? dispute.kind === "selection"
      ? "The winner follows from the rule in the agreement, so no ruling can change it. If the evidence behind it is wrong, correct that evidence instead."
      : "This agreement does not let anybody repeat an automatic check, so you can only dismiss the challenge."
    : outcome === null ? "Read the work and the evidence first."
    : outcome === "dismissed" ? dispute.kind === "selection" ? "The sponsor's choice stays as it is." : "The contested result stays as it is."
    : dispute.kind === "selection" ? "The sponsor's choice no longer counts, and a reviewer chooses the winner."
    : dispute.kind === "eligibility" ? "That submission then counts as not meeting this requirement."
    : repeats ? "The check runs again on the same files, and its new result counts. Nobody can set that result." : "The requirement then counts as met.";
  return (
    <form className="va-stack-sm va-dispute-form" onSubmit={event => {
      event.preventDefault();
      if (outcome) act(() => vectorApi.ruleDispute(taskId, { disputeId: dispute.id, outcome, reason, basis: outcome === "upheld" && repeats && basis ? basis : undefined }), "Your ruling is recorded.");
    }}>
      <div className="va-segmented" role="group" aria-label="Your ruling" style={{ alignSelf: "flex-start" }}>
        {(["dismissed", "upheld"] as const).map(value => (
          <button key={value} type="button" className="va-seg-btn" data-active={outcome === value} aria-pressed={outcome === value} disabled={value === "upheld" && final} onClick={() => setOutcome(value)}>
            {value === "dismissed" ? "Dismiss the challenge" : "Uphold the challenge"}
          </button>
        ))}
      </div>
      <p className="va-hint" style={{ margin: 0 }}>{effect}</p>
      {outcome === "upheld" && repeats && <BasisField value={basis} onChange={setBasis} />}
      <ReasonField label="Why? Both sides read this." value={reason} onChange={setReason} />
      <div className="va-actions-row">
        <button type="submit" className="va-btn va-btn-primary" disabled={busy || !outcome}>Record ruling</button>
        <span className="va-hint">You cannot change it afterwards.</span>
      </div>
    </form>
  );
}

function Answer({ taskId, dispute, busy, act }: Omit<Props, "review"> & { dispute: DisputeRecord }) {
  const [reason, setReason] = useState("");
  return (
    <form className="va-stack-sm va-dispute-form" onSubmit={event => { event.preventDefault(); act(() => vectorApi.counterChallenge(taskId, { disputeId: dispute.id, reason }), "The reviewer sees your answer."); }}>
      <ReasonField label="Your answer. The reviewer reads both sides." value={reason} onChange={setReason} />
      <button type="submit" className="va-btn" style={{ alignSelf: "flex-start" }} disabled={busy}>Send the answer</button>
    </form>
  );
}

/** For a participant whose work is not ahead: another submission is, and what people wrote in its favour. */
export function Ahead({ review: { leading, criteria, resolution } }: Pick<Props, "review">) {
  if (!leading) return null;
  const said: [string, string][] = [
    ...(leading.chosen ? [[`Chosen by ${leading.chosen.by === "sponsor" ? "the sponsor" : "a reviewer"}`, leading.chosen.reason] as [string, string]] : []),
    ...leading.decisions.map(({ criterion, by, reason }): [string, string] => [criteria.find(item => item.id === criterion)?.description || criterion,
      by === "silence" ? "The sponsor did not decide in time. By the agreement that counts as met." : `Met, says ${by === "reviewer" ? "a reviewer" : "the sponsor"}. ${reason ?? ""}`]),
  ];
  return (
    <section className="va-pane va-pane-pad va-stack-sm">
      <div>
        <h2 className="va-section-title">{resolution ? "The submission that won" : "The submission that is ahead"}</h2>
        <div className="va-hint">{said.length ? "It is not yours. Only the sponsor and the reviewers see its files. This is what they wrote about it:" : "It is not yours. It is ahead by the rule above, and only the sponsor sees its files."}</div>
      </div>
      {said.map(([what, why]) => <p key={what} className="va-dispute-said"><strong>{what}</strong><br />{why}</p>)}
    </section>
  );
}

/** For a participant while the challenge window is open, and only if there is something to contest. */
export function Contest({ taskId, review, busy, act }: Props) {
  const [key, setKey] = useState("");
  const [reason, setReason] = useState("");
  const id = useId();
  const choices = contestable(review);
  const chosen = choices.find(item => item.key === key);
  if (!review.actions.challenge || !choices.length) return null;
  const until = review.schedule.find(item => item.stage === "challenge")?.endsAt;
  const group = (about: "own" | "leader", label: string) => choices.some(item => item.about === about) && (
    <optgroup label={label}>{choices.filter(item => item.about === about).map(item => <option key={item.key} value={item.key}>{item.text}</option>)}</optgroup>
  );
  return (
    <form className="va-pane va-pane-pad va-stack-sm" onSubmit={event => {
      event.preventDefault();
      if (chosen) act(() => vectorApi.openChallenge(taskId, { submissionId: review.ownSubmission!, criterion: chosen.criterion, target: chosen.target, reason }).then(() => { setKey(""); setReason(""); }),
        review.reviewed ? "Contested. A reviewer decides." : "Contested. The check runs again.");
    }}>
      <h3 className="va-section-title">Contest a result</h3>
      <p className="va-hint" style={{ margin: 0 }}>
        {review.reviewed ? "The sponsor can answer, and a reviewer decides." : "This agreement has no reviewers. The check runs once more on the same files, and that result stands."}
        {until && ` You can do this until ${formatShortTimestamp(until)}.`}
      </p>
      <div className="va-field">
        <label className="va-label" htmlFor={id}>What you contest</label>
        <select id={id} className="va-select" required value={chosen ? key : ""} onChange={event => setKey(event.target.value)}>
          <option value="" disabled>Choose…</option>
          {group("own", "Your submission")}
          {group("leader", "The submission that is ahead")}
        </select>
      </div>
      <ReasonField label="What is wrong, and where can others see it?" value={reason} onChange={setReason} />
      <button type="submit" className="va-btn va-btn-primary" style={{ alignSelf: "flex-start" }} disabled={busy}>Contest</button>
    </form>
  );
}

/** Every challenge that the viewer may see, with what both sides and the reviewer said. */
export function Disputes({ taskId, review, busy, act }: Props) {
  if (!review.disputes.length && review.role === "participant") return null;
  return (
    <section className="va-pane va-pane-pad va-stack-sm">
      <h2 className="va-section-title">Disputes & rulings ({review.disputes.length})</h2>
      {!review.disputes.length && <div className="va-hint">Nobody has contested a result.</div>}
      {review.disputes.map(dispute => {
        const open = !dispute.outcome && !dispute.lapsed;
        const said: [string, string | null][] = [
          [dispute.submissionId === review.ownSubmission ? "You" : participantName(review, dispute.submissionId), dispute.reason],
          [review.role === "sponsor" ? "You" : "Sponsor", dispute.counterargument],
          ["Reviewer", dispute.ruling],
        ];
        return (
          <article key={dispute.id} className="va-dispute va-stack-sm">
            <header className="va-dispute-head">
              <h3>{contested(review, dispute)}</h3>
              <StatusIndicator label={dispute.outcome === "upheld" ? "Upheld" : dispute.outcome === "dismissed" ? "Dismissed" : dispute.lapsed ? "No ruling in time, the result stands" : "Open"}
                tone={dispute.outcome === "upheld" ? "pass" : open ? "warn" : "neutral"} />
            </header>
            {said.map(([who, text]) => text && <p key={who} className="va-dispute-said"><strong>{who}:</strong> {text}</p>)}
            {open && review.actions.counter && !dispute.counterargument && <Answer taskId={taskId} dispute={dispute} busy={busy} act={act} />}
            {open && (review.actions.rule ? <Ruling taskId={taskId} review={review} dispute={dispute} busy={busy} act={act} />
              : review.reviewed && <p className="va-hint" style={{ margin: 0 }}>{review.stage === "challenge" ? "A reviewer can rule on it when the challenge window has closed." : "It waits for a reviewer's ruling."}</p>)}
          </article>
        );
      })}
    </section>
  );
}

/** For evidence that is demonstrably wrong, whether somebody contested it or not. It never sets a result. */
export function CorrectEvidence({ taskId, review, busy, act, selected }: Props & { selected: string }) {
  const [submissionId, setSubmissionId] = useState(selected);
  const [disposition, setDisposition] = useState<"re-execute" | "unrecoverable">("re-execute");
  const [basis, setBasis] = useState<CorrectionBasis | "">("");
  const [reason, setReason] = useState("");
  const id = useId();
  return (
    <details className="va-details va-pane va-pane-pad">
      <summary>Correct the evidence of an automatic check</summary>
      <form className="va-stack-sm" style={{ maxWidth: 640 }} onSubmit={event => {
        event.preventDefault();
        if (basis) act(() => vectorApi.correctVerification(taskId, { submissionId, disposition, basis, reason }).then(() => setReason("")), "The correction is recorded.");
      }}>
        <p className="va-hint" style={{ margin: 0 }}>Only for evidence that is demonstrably wrong, also when nobody contested it. The old evidence stays in the record, and nobody can set a result.</p>
        <div className="va-field">
          <label className="va-label" htmlFor={`${id}-submission`}>Submission</label>
          <select id={`${id}-submission`} className="va-select" value={submissionId} onChange={event => setSubmissionId(event.target.value)}>
            {review.candidates.map(item => <option key={item.id} value={item.id}>{participantName(review, item.id)}</option>)}
          </select>
        </div>
        <BasisField value={basis} onChange={setBasis} />
        <div className="va-field">
          <label className="va-label" htmlFor={`${id}-next`}>What happens next</label>
          <select id={`${id}-next`} className="va-select" value={disposition} onChange={event => setDisposition(event.target.value as "re-execute" | "unrecoverable")}>
            <option value="re-execute">The check runs again on the same files</option>
            <option value="unrecoverable">Nothing: no correct evidence can be made, so there is no result</option>
          </select>
        </div>
        <ReasonField label="How can others see that it is wrong?" value={reason} onChange={setReason} />
        <button type="submit" className="va-btn" style={{ alignSelf: "flex-start" }} disabled={busy}>Record correction</button>
      </form>
    </details>
  );
}
