"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ADAPTER_LABELS } from "@/lib/verification/methods";
import { connectCompetitiveWallet, marketRequest, requireWalletChain, sendCompetitiveTransaction, useAction } from "./competition-market";
import { StageTimeline, When, type LifecycleView } from "./lifecycle-view";

const api = "/api/marketplace/v2";
type Source = "automated" | "sponsor" | "reviewer" | null;
type Criterion = { id: string; method: keyof typeof ADAPTER_LABELS; description: string };
type CriterionOutcome = { criterion: string; status: string; metric?: number; source?: Source; supersedes?: { source: "sponsor"; outcome: string }; escalated?: boolean };
type Candidate = { id: string; at: string; eligibility: string; metric?: number; outcomes: CriterionOutcome[] };
type Outcome = { winner: string | null; status: string; candidates: Candidate[] };
type Dispute = { id: string; kind: "rejection" | "eligibility" | "selection"; upholdable?: boolean; submissionId: string; criterion: string | null; targetSubmissionId: string | null;
  targetCriterion: string | null; reason: string; at: string; counterargument: string | null; outcome: string | null; ruling: string | null; ruledAt: string | null };
type Decision = { kind: string; actorId: string | null; at: string; subject: string; outcome: string | null; reason: string | null };
type Actions = { assess: boolean; nominate: boolean; counter: boolean; challenge: boolean; rule: boolean; assessIndependently: boolean; finalize: boolean; sign: boolean; correct: boolean };
type Correction = { id: string; submissionId: string; sequence: number; invalidatedEvidence: string | null; disposition: "re-execute" | "unrecoverable"; basis: string; reason: string; actorId: string; disputeId: string | null; createdAt: string };
type Review = { title: string; stage: string; chainStatus: number; chainTime: string; schedule: LifecycleView["schedule"]; role: "participant" | "sponsor" | "reviewer";
  manifestHash: string; activeReviewer: boolean; ownSubmission: string | null; candidates: Candidate[]; actions: Actions;
  nomination: { id: string; reason: string; superseded: boolean; supersededBy: string | null } | null; selection: { method: string; rules?: string };
  criteria: Criterion[]; provisional: Outcome | null; provisionalRecorded: boolean; current: Outcome | null; resolution: Outcome | null; resolutionHash: string | null;
  disputes: Dispute[]; audit?: { decisions: Decision[] }; corrections: Correction[];
  policies: { correction: { maxCorrectionsPerSubmission: number; bases: string[] }; fallback: { availableAt: string } } | null };
type Attempt = { attempt: number; round: number; outcome: string; errorCode: string | null; diagnostic: string | null; startedAt: string; finishedAt: string | null; evidenceHash: string | null; current: boolean; invalidated?: boolean };
type Verification = { status: string; currentEvidence: string | null; escalated: boolean; round: number; maxRounds: number; roundAttempts: number; maxRoundAttempts: number; nextAttemptAt: string | null;
  lastError: string | null; guidance: string | null; retriesRemaining: number | null; attempts: Attempt[]; retries: { round: number; actorId: string; reason: string; at: string }[];
  corrections?: { sequence: number; disposition: string; basis: string; reason: string; evidenceHash: string | null; createdAt: string }[]; unrecoverable?: boolean };
type SubmissionDetail = { artifacts: { name: string; format: string; sha256: string }[]; job: { status: string }; verification: Verification | null;
  assessments: { criterion: string; outcome: string; reason: string }[];
  reviewerAssessments: { criterion: string; outcome: string; reason: string }[];
  receipts: { status: string; attempt: number; evidenceHash: string; results: { criterion: string; status: string; summary?: string; metric?: number }[] }[] };
type Transaction = { to: string; data: string };
type Settlement = { status: string; resolutionHash: string | null; events: { txHash: string; event: string; blockNumber: string }[]; confirmations: number; chainId: number;
  authorization: { stage: string; reviewerId: string; signer: string; validUntil: string; transaction: Transaction } | null;
  authorizations: { stage: string; reviewerId: string; signer: string; validUntil: string; recordedAt: string }[];
  fallback: { policy: string; availableAt: string; available: boolean; transaction?: Transaction } };
type ReviewAction = { path: string; label: string; body: object; options?: { key: string; label: string; choices: { value: string; label: string }[]; optional?: boolean } };

const words: Record<string, string> = {
  submission: "Submissions open", "sponsor-review": "Sponsor review", challenge: "Challenge window", primary: "Independent review", backup: "Backup reviewer window",
  unresolved: "Review windows elapsed", "no-eligible": "No eligible entries", "pending-human-review": "Awaiting human review", "not-evaluated": "Not evaluated",
  "execution-error": "Infrastructure error (not a failure)", "awaiting-reconciliation": "Awaiting reconciliation", "unrecognized-chain-record": "Unrecognized chain record", "awaiting-confirmation": "Awaiting confirmation",
  pending: "Pending", eligible: "Eligible", ineligible: "Ineligible", passed: "Passed", failed: "Failed", upheld: "Upheld", dismissed: "Dismissed",
  queued: "Queued", running: "Running", complete: "Complete", interrupted: "Interrupted (worker lost)", participant: "Participant", sponsor: "Sponsor", reviewer: "Reviewer",
  "first-valid": "First valid entry", "best-measured": "Best measured result", "sponsor-choice": "Sponsor choice", funded: "Funded", paid: "Paid", refunded: "Refunded",
  "sponsor-assessment": "Sponsor assessment", "reviewer-assessment": "Independent assessment", nomination: "Sponsor nomination", counterargument: "Sponsor response",
  ruling: "Reviewer ruling", "verification-retry": "Verification retry", resolution: "Resolution frozen", pay: "Pay winner", refund: "Refund sponsor",
  "verification-correction": "Verification correction", "re-executing": "Re-running verification (evidence invalidated)", "timeout-refunded": "Refunded after reviewer timeout",
  "re-execute": "Re-execute", unrecoverable: "Unrecoverable", "replay-mismatch": "Replay mismatch", "environment-defect": "Environment defect",
  "adapter-defect": "Adapter defect", "infrastructure-defect": "Infrastructure defect",
};
const label = (value: string) => words[value] ?? (value.charAt(0).toUpperCase() + value.slice(1).replaceAll("-", " "));
// A criterion whose verification was declared unrecoverable (not the "unresolved" review stage).
const outcomeLabel = (value: string) => value === "unresolved" ? "Verification unrecoverable (unresolved)" : label(value);
const basisChoices = ["replay-mismatch", "environment-defect", "adapter-defect", "infrastructure-defect"].map(value => ({ value, label: label(value) }));
const sources: Record<string, string> = { automated: "Automated", sponsor: "Sponsor", reviewer: "Independent reviewer" };
const kinds: Record<Dispute["kind"], string> = { rejection: "Rejection challenge", eligibility: "Eligibility challenge", selection: "Selection challenge" };
const short = (id: string) => id.slice(0, 8);
const human = (criterion?: Criterion) => criterion?.method === "sponsor-review@1";

export function CompetitionReview({ id }: { id: string }) {
  const [review, setReview] = useState<Review>();
  const [settlement, setSettlement] = useState<Settlement>();
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState<SubmissionDetail>();
  const [action, setAction] = useState<ReviewAction>();
  const [notice, setNotice] = useState("");
  const { error, setError, busy, run } = useAction();
  const endpoint = `/reviews/${id}`;
  const settlementPath = `/settlements/${id}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    const { review: value, settlement } = await marketRequest<{ review: Review; settlement: Settlement }>(`${endpoint}/history`, undefined, signal);
    setReview(value);
    setSettlement(settlement);
    setSelected(previous => previous ?? value.ownSubmission ?? undefined);
  }, [endpoint]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [load, setError]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    marketRequest<SubmissionDetail>(`/submissions/${selected}`, undefined, controller.signal).then(setDetail).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [selected, setError]);

  async function refresh(reconcile = false) {
    // Refresh asks the server to record any new confirmed chain receipts first (a bounded, explicit write).
    if (reconcile && review?.chainStatus) await marketRequest(`${settlementPath}/reconcile`, {}).catch(() => undefined);
    await load();
    if (selected) setDetail(await marketRequest(`/submissions/${selected}`));
  }

  const decided = review?.resolution ?? review?.current ?? review?.provisional;
  const candidate = decided?.candidates.find(item => item.id === selected) ?? review?.candidates.find(item => item.id === selected);
  const choice = [{ value: "passed", label: "Pass" }, { value: "failed", label: "Fail" }];
  const sponsor = review?.role === "sponsor";
  const participant = review?.role === "participant";
  const startAction = (value: ReviewAction) => { setNotice(""); setAction(value); };
  const actions = review?.actions;
  const winner = review?.current?.winner ?? review?.provisional?.winner ?? null;
  const ownChallenges = review?.disputes ?? [];
  const lifecycle: LifecycleView | null = review ? { phase: review.stage, label: label(review.stage), terminal: false, clock: "chain", nextDeadline: null, schedule: review.schedule } : null;
  const eligibleChoices = review?.candidates.filter(item => item.eligibility === "eligible").map(item => ({ value: item.id, label: `Submission ${short(item.id)}` })) ?? [];
  const needsSelection = review?.selection.method === "sponsor-choice" && (!review.nomination || review.nomination.superseded);
  const automatedChallenge = (item: Dispute) => item.kind === "rejection" && item.upholdable === true && !human(review?.criteria.find(criterion => criterion.id === item.criterion));
  const selectedCorrections = review?.corrections.filter(item => item.submissionId === selected) ?? [];
  const correctable = Boolean(actions?.correct && detail?.verification && ["complete", "unresolved"].includes(detail.verification.status) && !detail.verification.unrecoverable
    && selectedCorrections.length < (review?.policies?.correction.maxCorrectionsPerSubmission ?? 0));
  const execute = (transaction: Transaction, done: string) => run(async () => {
    const { provider, address } = await connectCompetitiveWallet();
    if (!settlement) throw new Error("Refresh settlement status first.");
    await requireWalletChain(provider, settlement.chainId);
    await sendCompetitiveTransaction(provider, address, transaction);
    setNotice(done); await refresh(true);
  });

  return <div className="vp-competition-review">
    <header className="vp-page-heading"><div><div className="vp-eyebrow">SUBMISSIONS · REVIEW · SETTLEMENT</div><h1>{review?.title ?? "Competition review"}</h1>
      {review && <p>Chain time <When iso={review.chainTime} /> · you are the {label(review.role).toLowerCase()}{review.activeReviewer ? " deciding this stage" : ""}.</p>}</div>
      <button className="vp-button-secondary" disabled={busy} onClick={() => void run(() => refresh(true))}>Refresh</button></header>
    {error && <p role="alert" className="vp-error">{error}</p>}
    {notice && <p role="status" className="vp-detail-notice">{notice}</p>}
    {!review ? !error && <p role="status">Loading review…</p> : <>
      <div className="vp-review-phase"><strong>{label(review.stage)}</strong><span>{label(review.role)}</span>
        <span>{review.resolutionHash ? `Resolution ${short(review.resolutionHash)}` : `Manifest ${short(review.manifestHash)}`}</span></div>
      {lifecycle && <StageTimeline lifecycle={lifecycle} current={review.resolution ? undefined : review.stage === "unresolved" ? "none" : review.stage} />}

      <section className="vp-panel vp-detail-section"><h2>Eligibility and selection</h2>
        <p>Selection method: {label(review.selection.method)}. {review.selection.rules}</p>
        {review.nomination && <p className={review.nomination.superseded ? "vp-superseded" : undefined}>Sponsor nomination: Submission {short(review.nomination.id)}
          {review.nomination.superseded && <> — <strong>superseded</strong> by {review.nomination.supersededBy}</>}</p>}
        {review.provisional && <p>Provisional outcome{review.provisionalRecorded ? " (recorded when sponsor review closed)" : ""}: {review.provisional.winner ? `Submission ${short(review.provisional.winner)}` : label(review.provisional.status)}</p>}
        {review.current && !review.resolution && <p>Current outcome: {review.current.winner ? `Submission ${short(review.current.winner)}` : label(review.current.status)}</p>}
        {review.resolution && <p role="status">Final outcome: {review.resolution.winner ? `Submission ${short(review.resolution.winner)}` : label(review.resolution.status)}</p>}
        {review.candidates.length > 0 && <ul className="vp-competition-list">{review.candidates.map(item => <li key={item.id}>
          <button className="vp-text-button" aria-pressed={selected === item.id} onClick={() => { if (selected !== item.id) { setDetail(undefined); setSelected(item.id); } }}>Inspect submission {short(item.id)}</button>
          <span>{label(item.eligibility)}{item.metric === undefined ? "" : ` · Measured result ${item.metric}`}</span>
          <When iso={item.at} />
          {actions?.nominate && item.eligibility === "eligible" &&
            <button className="vp-button-secondary" onClick={() => startAction({ path: "nominate", label: "Record sponsor nomination", body: { submissionId: item.id } })}>Nominate</button>}
        </li>)}</ul>}
        {!review.candidates.length && !participant && <p>No submissions have been received.</p>}
      </section>

      {selected && <section className="vp-panel vp-detail-section"><h2>Evidence for {short(selected)}</h2>
        {detail ? <>
          <VerificationPanel verification={detail.verification} status={detail.job.status} frozen={Boolean(review.resolution)} busy={busy}
            onRetry={() => startAction({ path: `/submissions/${selected}/retry`, label: "Request a verification retry", body: {} })} />
          {correctable && <div className="vp-detail-actions">
            <button className="vp-button-secondary" onClick={() => startAction({ path: "corrections", label: "Invalidate evidence and re-run verification",
              body: { submissionId: selected, disposition: "re-execute" }, options: { key: "basis", label: "Why the evidence is demonstrably incorrect", choices: basisChoices } })}>Invalidate evidence and re-run</button>
            <button className="vp-button-secondary" onClick={() => startAction({ path: "corrections", label: "Declare verification unrecoverable",
              body: { submissionId: selected, disposition: "unrecoverable" }, options: { key: "basis", label: "Why verification cannot be recovered", choices: basisChoices } })}>Declare unrecoverable</button>
            <p className="vp-muted">Corrections never set a result. {review.policies?.correction.maxCorrectionsPerSubmission} per submission; {selectedCorrections.length} used.</p>
          </div>}
          <ul className="vp-competition-list">{detail.artifacts.map(file => <li key={file.name}>
            <a href={`${api}/submissions/${selected}/artifacts/${file.name}`} download>{file.name}</a><span>{file.format}</span>
            <code>{file.sha256}</code></li>)}</ul>
          <div className="vp-detail-actions"><a className="vp-button-secondary" href={`${api}/submissions/${selected}/evidence`} download={`evidence-${selected}.json`}>Export evidence</a></div>
          <ul className="vp-competition-list">{review.criteria.map(criterion => {
            const receipt = detail.receipts.find(item => item.evidenceHash === detail.verification?.currentEvidence) ?? detail.receipts[0];
            const automated = receipt?.results.find(result => result.criterion === criterion.id);
            const sponsorView = detail.assessments.find(result => result.criterion === criterion.id);
            const independent = detail.reviewerAssessments.find(result => result.criterion === criterion.id);
            const result = candidate?.outcomes.find(result => result.criterion === criterion.id);
            const outcome = result?.status ?? sponsorView?.outcome ?? automated?.status ?? "not-evaluated";
            const assessAction = (path: string) => startAction({ path, label: `Assess ${criterion.id}`,
              body: { submissionId: selected, criterion: criterion.id }, options: { key: "outcome", label: "Outcome", choices: choice } });
            const ownEntry = participant && selected === review.ownSubmission;
            return <li key={criterion.id}><strong>{criterion.description}</strong><span>{outcomeLabel(outcome)}{result?.source ? ` · ${sources[result.source]}` : ""}</span>
              <p className="vp-muted">{ADAPTER_LABELS[criterion.method] ?? criterion.method}{automated?.summary ? ` — ${automated.summary}` : ""}</p>
              {sponsorView && <p className={result?.supersedes ? "vp-superseded" : undefined}><strong>Sponsor assessment</strong> {label(sponsorView.outcome)}: {sponsorView.reason}
                {result?.supersedes && <> <em>(superseded by the independent reviewer)</em></>}</p>}
              {independent && <p><strong>Independent assessment</strong> {label(independent.outcome)}: {independent.reason}</p>}
              {result?.escalated && <p className="vp-muted">The sponsor did not assess this criterion in time. It has passed to the appointed reviewer.</p>}
              {human(criterion) && sponsor && actions?.assess && !sponsorView &&
                <button className="vp-button-secondary" onClick={() => assessAction(`/tasks/${id}/assessments`)}>Assess criterion</button>}
              {human(criterion) && actions?.assessIndependently && outcome === "pending-human-review" &&
                <button className="vp-button-secondary" onClick={() => assessAction("assessment")}>Record independent assessment</button>}
              {ownEntry && actions?.challenge && outcome !== "passed" && !ownChallenges.some(item => item.criterion === criterion.id) &&
                <button className="vp-button-secondary" onClick={() => startAction({ path: "challenge", label: `Challenge ${criterion.id}`, body: { submissionId: selected, criterion: criterion.id } })}>Challenge criterion</button>}
              {ownEntry && !human(criterion) && outcome === "failed" && <p className="vp-muted">Automated results are reproducible from the exported evidence. If you can show the evidence is wrong (for example, it does not replay), challenge it: the independent reviewer can invalidate it and re-run verification on the same files, but cannot set a result.</p>}
            </li>;
          })}</ul>
        </> : <p role="status">Loading evidence…</p>}
      </section>}

      <section className="vp-panel vp-detail-section"><h2>Disputes</h2>
        {participant && actions?.challenge && review.ownSubmission && <div className="vp-detail-actions">
          {winner && winner !== review.ownSubmission && review.criteria.some(human) && !ownChallenges.some(item => item.kind === "eligibility") &&
            <button className="vp-button-secondary" onClick={() => startAction({ path: "challenge", label: "Challenge the provisional winner's eligibility",
              body: { submissionId: review.ownSubmission, targetSubmission: winner },
              options: { key: "targetCriterion", label: "Sponsor-passed criterion you contest", choices: review.criteria.filter(human).map(item => ({ value: item.id, label: item.description })) } })}>
              Challenge winner&apos;s eligibility</button>}
          {winner && winner !== review.ownSubmission && !ownChallenges.some(item => item.kind === "selection") &&
            <button className="vp-button-secondary" onClick={() => startAction({ path: "challenge", label: "Challenge provisional selection", body: { submissionId: review.ownSubmission } })}>Challenge provisional selection</button>}
        </div>}
        {review.disputes.length ? <ul className="vp-competition-list">{review.disputes.map(item => <li key={item.id}>
          <strong>{kinds[item.kind]}{item.criterion ? ` · criterion ${item.criterion}` : item.targetCriterion ? ` · ${short(item.targetSubmissionId!)} / ${item.targetCriterion}` : ""}</strong>
          <span>{item.outcome ? label(item.outcome) : "Open"}</span>
          <p>{item.reason}</p>{item.counterargument && <p><strong>Sponsor response</strong> {item.counterargument}</p>}
          {item.ruling && <p><strong>Reviewer ruling</strong> {item.ruling}</p>}
          {actions?.counter && !item.counterargument && <button className="vp-button-secondary" onClick={() =>
            startAction({ path: "counter", label: "Record counterargument", body: { disputeId: item.id } })}>Respond</button>}
          {item.upholdable === false && !item.outcome && <p className="vp-muted">{item.kind === "rejection"
            ? "This challenge disputes an automated result in an agreement committed before verification corrections existed. It can be dismissed with a reason but not upheld."
            : "This challenge disputes a selection computed from the committed rule. Reviewers cannot override it; it can be dismissed with a reason. If evidence behind it is wrong, correct that evidence instead."}</p>}
          {automatedChallenge(item) && !item.outcome && <p className="vp-muted">Upholding this challenge does not pass the criterion: it invalidates the current evidence and re-runs verification on the same files.</p>}
          {actions?.rule && !item.outcome && (automatedChallenge(item) ? <>
            <button className="vp-button-secondary" onClick={() => startAction({ path: "rule", label: "Uphold: invalidate evidence and re-run verification", body: { disputeId: item.id, outcome: "upheld" },
              options: { key: "basis", label: "Why the evidence is demonstrably incorrect", choices: basisChoices } })}>Uphold and re-run</button>
            <button className="vp-button-secondary" onClick={() => startAction({ path: "rule", label: "Dismiss challenge", body: { disputeId: item.id, outcome: "dismissed" } })}>Dismiss</button></>
            : <button className="vp-button-secondary" onClick={() => startAction({ path: "rule", label: "Record independent ruling", body: { disputeId: item.id },
            options: { key: "outcome", label: "Ruling", choices: item.upholdable === false ? [{ value: "dismissed", label: "Dismiss" }] : [{ value: "upheld", label: "Uphold" }, { value: "dismissed", label: "Dismiss" }] } })}>Decide dispute</button>)}
        </li>)}</ul> : <p>No disputes recorded.</p>}
      </section>

      {action && <form className="vp-panel vp-detail-section vp-competition-form" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const option = action.options && data.get(action.options.key);
        const { targetSubmission, ...body } = action.body as { targetSubmission?: string };
        const extra = targetSubmission ? { target: { submissionId: targetSubmission, criterion: option } }
          : action.options && option ? { [action.options.key]: option } : {};
        void run(async () => {
          await marketRequest(action.path.startsWith("/") ? action.path : `${endpoint}/${action.path}`, { ...body, reason: data.get("reason"), ...extra });
          setNotice(`${action.label} saved.`); setAction(undefined); await refresh();
        });
      }}><h2>{action.label}</h2>
        {action.options && <label className="vp-field">{action.options.label}<select name={action.options.key} required={!action.options.optional} defaultValue="">
          <option value="">{action.options.optional ? "Keep the computed outcome" : "Choose…"}</option>{action.options.choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>}
        <label className="vp-field">Reason<textarea name="reason" minLength={12} maxLength={2000} required /></label>
        <div className="vp-detail-actions"><button className="vp-button" disabled={busy}>Save to audit history</button>
          <button type="button" className="vp-button-secondary" onClick={() => setAction(undefined)} disabled={busy}>Cancel</button></div>
      </form>}

      {review.audit?.decisions.length ? <section className="vp-panel vp-detail-section"><h2>Decision history</h2>
        <ol className="vp-decision-list">{review.audit.decisions.map((item, index) => <li key={`${item.kind}-${item.subject}-${index}`}>
          <When iso={item.at} /><strong>{label(item.kind)}{item.outcome ? ` · ${item.outcome.split("/").map(part => label(part)).join(" · ")}` : ""}</strong>
          <span className="vp-muted vp-detail-mono">{item.kind === "resolution" ? short(item.subject) : item.subject.split(/[/:]/).map((part, i) => i === 0 && part.length > 30 ? short(part) : part).join(" / ")}</span>
          {item.reason && <p>{item.reason}</p>}</li>)}</ol>
        <p className="vp-muted">Every entry is immutable. Later decisions supersede earlier ones without erasing them.</p></section> : null}

      <section className="vp-panel vp-detail-section"><h2>Settlement</h2>
        {settlement && <p>Chain status: {label(settlement.status)}</p>}
        {settlement?.events.length ? <ul className="vp-competition-list">{settlement.events.map(item => <li key={item.txHash}>
          <strong>{label(item.event)}</strong><span>Block {item.blockNumber}</span><code>{item.txHash}</code></li>)}</ul> : <p>No confirmed transactions to display.</p>}
        {settlement?.authorization && settlement.status === "confirmed" && <div className="vp-verification">
          <p><strong>Settlement authorized</strong> by the {settlement.authorization.stage} reviewer ({short(settlement.authorization.signer)}…), valid until <When iso={settlement.authorization.validUntil} />.</p>
          <p className="vp-muted">Any party to this task can execute it from their own wallet. Vector holds no key and does not broadcast it.</p></div>}
        {settlement && settlement.authorizations.length > 0 && <details><summary>Authorization history ({settlement.authorizations.length})</summary>
          <ol className="vp-decision-list">{settlement.authorizations.map(item => <li key={item.stage}><When iso={item.recordedAt} />
            <strong>{item.stage === "primary" ? "Primary" : "Backup"} reviewer signed</strong><span className="vp-muted">Signer {item.signer} · valid until <When iso={item.validUntil} /></span></li>)}</ol></details>}
        {settlement?.status === "confirmed" && (settlement.fallback.available
          ? <p role="status">Both reviewer windows have ended without settlement. Under the committed timeout policy any party to the task can now return the full reward to the sponsor. No winner can be paid.</p>
          : <p className="vp-muted">If no settlement is executed by <When iso={settlement.fallback.availableAt} />, the reward can only be returned to the sponsor (reviewer-timeout policy).</p>)}
        <div className="vp-detail-actions">
          {actions?.finalize && <button className="vp-button" disabled={busy}
            onClick={() => startAction({ path: "finalize", label: "Finalize the resolution", body: {},
              ...(needsSelection ? { options: { key: "selection", label: "Select an eligible submission", optional: !review.nomination?.superseded, choices: eligibleChoices } } : {}) })}>Finalize resolution</button>}
          {actions?.sign && !settlement?.authorization && <button className="vp-button" disabled={busy} onClick={() => void run(async () => {
            const { provider, address } = await connectCompetitiveWallet();
            const plan = await marketRequest<{ typedData: { domain: { chainId: number }; types: object; primaryType: string; message: object }; from: string }>(`${settlementPath}/plan`, {});
            await requireWalletChain(provider, Number(plan.typedData.domain.chainId));
            if (plan.from !== address) throw new Error("Select the appointed reviewer wallet.");
            const typed = { ...plan.typedData, types: { ...plan.typedData.types, EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" },
              { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }] } };
            const signature = await provider.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify(typed)] });
            await marketRequest(`${settlementPath}/plan`, { signature });
            setNotice("Settlement authorized. You or any other party can now execute it."); await refresh();
          })}>Sign settlement authorization</button>}
          {settlement?.authorization && settlement.status === "confirmed" && <button className="vp-button" disabled={busy}
            onClick={() => void execute(settlement.authorization!.transaction, `Settlement transaction mined. It is recorded after ${settlement.confirmations} confirmations.`)}>Execute settlement</button>}
          {settlement?.status === "confirmed" && settlement.fallback.available && settlement.fallback.transaction && <button className="vp-button" disabled={busy}
            onClick={() => void execute(settlement.fallback.transaction!, `Refund transaction mined. It is recorded after ${settlement.confirmations} confirmations.`)}>Refund sponsor (reviewer timeout)</button>}
          <Link className="vp-text-button" href={participant ? "/workspace?view=discover&history=1" : sponsor ? "/workspace?view=competitive" : "/workspace?view=review"}>Back to workspace</Link>
          <a className="vp-button-secondary" href={`${api}${endpoint}/history`} download={`vector-history-${id}.json`}>Export audit history</a>
        </div>
      </section>
    </>}
  </div>;
}

function VerificationPanel({ verification, status, frozen, busy, onRetry }: { verification: Verification | null; status: string; frozen: boolean; busy: boolean; onRetry: () => void }) {
  if (!verification) return <p>Verification: {label(status)}</p>;
  const canRetry = verification.status === "unresolved" && !verification.unrecoverable && (verification.retriesRemaining ?? 0) > 0 && !frozen;
  return <div className={`vp-verification vp-verification-${verification.status}`}>
    <p>Verification: <strong>{verification.unrecoverable ? "Unrecoverable (unresolved)" : verification.status === "unresolved" ? "Unresolved" : label(verification.status)}</strong>{verification.escalated ? " · escalated to the operator" : ""}
      <span className="vp-muted"> · round {verification.round} of {verification.maxRounds}, attempt {verification.roundAttempts} of {verification.maxRoundAttempts}</span></p>
    {verification.nextAttemptAt && verification.status === "queued" && verification.roundAttempts > 0 && <p className="vp-muted">Next automatic attempt after <When iso={verification.nextAttemptAt} />.</p>}
    {verification.lastError && verification.status !== "complete" && <p role={verification.status === "unresolved" ? "alert" : undefined}>
      <strong>{verification.lastError}</strong>{verification.guidance ? ` — ${verification.guidance}` : ""}</p>}
    {verification.status === "unresolved" && !verification.unrecoverable && <p className="vp-muted">An unresolved verification is an infrastructure problem, never a failed criterion. Selection waits for it.</p>}
    {verification.unrecoverable && <p className="vp-muted">An independent reviewer declared this verification unrecoverable. It is not a failed criterion; it stays explicitly unresolved and cannot be retried, so selection cannot treat this entry as eligible.</p>}
    {verification.corrections && verification.corrections.length > 0 && <details open><summary>Verification corrections ({verification.corrections.length})</summary>
      <ol className="vp-decision-list">{verification.corrections.map(item => <li key={item.sequence}><When iso={item.createdAt} />
        <strong>Correction {item.sequence} · {label(item.disposition)} · {label(item.basis)}</strong><p>{item.reason}</p>
        {item.evidenceHash && <span className="vp-muted">Invalidated receipt <code>{item.evidenceHash.slice(0, 16)}…</code> (kept in the history)</span>}</li>)}</ol></details>}
    {canRetry && <button className="vp-button-secondary" disabled={busy} onClick={onRetry}>Retry verification ({verification.retriesRemaining} {verification.retriesRemaining === 1 ? "round" : "rounds"} left)</button>}
    {verification.attempts.length > 0 && <details><summary>Attempt history ({verification.attempts.length})</summary>
      <ol className="vp-decision-list">{verification.attempts.map(item => <li key={item.attempt} className={item.invalidated ? "vp-attempt-invalidated" : undefined}><When iso={item.startedAt} />
        <strong>Attempt {item.attempt} · round {item.round} · {label(item.outcome)}{item.current ? " · current evidence" : ""}{item.invalidated ? " · invalidated by a reviewer" : ""}</strong>
        {item.errorCode && <span className="vp-muted">{item.errorCode}{item.diagnostic ? `: ${item.diagnostic}` : ""}</span>}
        {item.evidenceHash && <code>{item.evidenceHash}</code>}</li>)}</ol></details>}
  </div>;
}
