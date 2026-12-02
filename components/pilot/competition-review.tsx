"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { connectCompetitiveWallet, marketRequest, sendCompetitiveTransaction, useAction } from "./competition-market";

const api = "/api/marketplace/v2";
type Criterion = { id: string; method: string; description: string };
type Candidate = { id: string; at: string; eligibility: string; metric?: number; outcomes: { criterion: string; status: string }[] };
type Outcome = { winner: string | null; status: string; candidates: Candidate[] };
type Review = { title: string; stage: string; chainStatus: number; role: "participant" | "sponsor" | "reviewer"; manifestHash: string;
  activeReviewer: boolean; ownSubmission: string | null; candidates: Candidate[]; nomination: { id: string } | null; selection: { method: string; rules?: string };
  criteria: Criterion[]; provisional: Outcome | null; resolution: Outcome | null; resolutionHash: string | null;
  disputes: { id: string; submissionId: string; criterion: string | null; reason: string; counterargument: string | null; outcome: string | null; ruling: string | null }[] };
type SubmissionDetail = { artifacts: { name: string; format: string; sha256: string }[]; job: { status: string };
  assessments: { criterion: string; outcome: string; reason: string }[];
  reviewerAssessments: { criterion: string; outcome: string; reason: string }[];
  receipts: { status: string; attempt: number; evidenceHash: string; results: { criterion: string; status: string; summary?: string; metric?: number }[] }[] };
type Settlement = { status: string; resolutionHash: string | null; events: { txHash: string; event: string; blockNumber: string }[] };
type ReviewAction = { path: string; label: string; body: object; options?: { key: string; label: string; choices: { value: string; label: string }[]; optional?: boolean } };

const label = (value: string) => ({ "no-eligible": "No eligible entries", "pending-human-review": "Awaiting human review", "not-evaluated": "Not evaluated",
  "sponsor-review": "Sponsor review", "primary": "Primary reviewer window", "backup": "Backup reviewer window", "execution-error": "Execution error",
  "unrecognized-chain-record": "Unrecognized chain record", "awaiting-confirmation": "Awaiting confirmation" } as Record<string, string>)[value] ?? (value.charAt(0).toUpperCase() + value.slice(1));
const short = (id: string) => id.slice(0, 8);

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

  useEffect(() => {
    const controller = new AbortController();
    marketRequest<Review>(endpoint, undefined, controller.signal).then(value => {
      setReview(value);
      if (value.ownSubmission) setSelected(value.ownSubmission);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    marketRequest<Settlement>(settlementPath, undefined, controller.signal).then(setSettlement).catch(() => undefined);
    return () => controller.abort();
  }, [endpoint, setError, settlementPath]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    marketRequest<SubmissionDetail>(`/submissions/${selected}`, undefined, controller.signal).then(setDetail).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [selected, setError]);

  async function refresh() {
    setReview(await marketRequest(endpoint));
    setSettlement(await marketRequest(settlementPath));
    if (selected) setDetail(await marketRequest(`/submissions/${selected}`));
  }

  const candidate = review?.resolution?.candidates.find(item => item.id === selected) ?? review?.candidates.find(item => item.id === selected)
    ?? review?.provisional?.candidates.find(item => item.id === selected);
  const choice = [{ value: "passed", label: "Pass" }, { value: "failed", label: "Fail" }];
  const judge = review?.activeReviewer && review?.chainStatus === 1 && !review?.resolution;
  const sponsor = review?.role === "sponsor";
  const participant = review?.role === "participant";
  const startAction = (value: ReviewAction) => { setNotice(""); setAction(value); };

  return <div className="vp-competition-review">
    <header className="vp-page-heading"><div><h1>{review?.title ?? "Competition review"}</h1><p>Submissions, review and settlement</p></div>
      <button className="vp-button-secondary" disabled={busy} onClick={() => void run(refresh)}>Refresh</button></header>
    {error && <p role="alert" className="vp-error">{error}</p>}
    {notice && <p role="status" className="vp-detail-notice">{notice}</p>}
    {!review ? !error && <p role="status">Loading review…</p> : <>
      <div className="vp-review-phase"><strong>{label(review.stage)}</strong><span>{label(review.role)}</span>
        <span>{review.resolutionHash ? `Resolution ${short(review.resolutionHash)}` : `Manifest ${short(review.manifestHash)}`}</span></div>
      <section className="vp-panel vp-detail-section"><h2>Eligibility and selection</h2>
        <p>Selection method: {label(review.selection.method.replaceAll("-", " "))}. {review.selection.rules}</p>
        {review.provisional && <p>Provisional outcome: {review.provisional.winner ? `Submission ${short(review.provisional.winner)}` : label(review.provisional.status)}</p>}
        {review.resolution && <p role="status">Final outcome: {review.resolution.winner ? `Submission ${short(review.resolution.winner)}` : label(review.resolution.status)}</p>}
        {review.candidates.length > 0 && <ul className="vp-competition-list">{review.candidates.map(item => <li key={item.id}>
          <button className="vp-text-button" aria-pressed={selected === item.id} onClick={() => { if (selected !== item.id) { setDetail(undefined); setSelected(item.id); } }}>Inspect submission {short(item.id)}</button>
          <span>{label(item.eligibility)}{item.metric === undefined ? "" : ` · Measured result ${item.metric}`}</span>
          <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>
          {sponsor && review.stage === "sponsor-review" && review.selection.method === "sponsor-choice" && !review.nomination && item.eligibility === "eligible" &&
            <button className="vp-button-secondary" onClick={() => startAction({ path: "nominate", label: "Record sponsor nomination", body: { submissionId: item.id } })}>Nominate</button>}
        </li>)}</ul>}
        {!review.candidates.length && !participant && <p>No submissions have been received.</p>}
      </section>
      {selected && <section className="vp-panel vp-detail-section"><h2>Evidence for {short(selected)}</h2>
        {detail ? <>
          <p>Verification: {label(detail.job.status)}</p>
          <ul className="vp-competition-list">{detail.artifacts.map(file => <li key={file.name}>
            <a href={`${api}/submissions/${selected}/artifacts/${file.name}`} download>{file.name}</a><span>{file.format}</span>
            <code>{file.sha256}</code></li>)}</ul>
          <div className="vp-detail-actions"><a className="vp-button-secondary" href={`${api}/submissions/${selected}/evidence`} download={`evidence-${selected}.json`}>Export evidence</a></div>
          <ul className="vp-competition-list">{review.criteria.map(criterion => {
            const automated = detail.receipts[0]?.results.find(result => result.criterion === criterion.id);
            const human = detail.assessments.find(result => result.criterion === criterion.id);
            const independent = detail.reviewerAssessments.find(result => result.criterion === criterion.id);
            const result = candidate?.outcomes.find(result => result.criterion === criterion.id);
            const outcome = result?.status ?? human?.outcome ?? automated?.status ?? "not-evaluated";
            const assignedHuman = criterion.method === "sponsor-review@1";
            const assessAction = (path: string) => startAction({ path, label: `Assess ${criterion.id}`,
              body: { submissionId: selected, criterion: criterion.id }, options: { key: "outcome", label: "Outcome", choices: choice } });
            return <li key={criterion.id}><strong>{criterion.description}</strong><span>{label(outcome)}</span>
              <p>{human?.reason ?? automated?.summary ?? criterion.method}</p>
              {independent && <p><strong>Independent assessment</strong> {independent.reason}</p>}
              {assignedHuman && sponsor && !human && ["submission", "sponsor-review"].includes(review.stage) &&
                <button className="vp-button-secondary" onClick={() => assessAction(`/tasks/${id}/assessments`)}>Assess criterion</button>}
              {assignedHuman && judge && outcome === "pending-human-review" && <button className="vp-button-secondary" onClick={() => assessAction("assessment")}>Record independent assessment</button>}
              {participant && review.stage === "challenge" && outcome !== "passed" && !review.disputes.some(item => item.criterion === criterion.id) &&
              <button className="vp-button-secondary" onClick={() => startAction({ path: "challenge", label: `Challenge ${criterion.id}`, body: { submissionId: selected, criterion: criterion.id } })}>Challenge criterion</button>}
            </li>;
          })}</ul>
        </> : <p role="status">Loading evidence…</p>}
      </section>}
      <section className="vp-panel vp-detail-section"><h2>Disputes</h2>
        {participant && review.stage === "challenge" && review.ownSubmission && review.provisional?.winner !== review.ownSubmission && !review.disputes.some(item => !item.criterion) &&
          <button className="vp-button-secondary" onClick={() => startAction({ path: "challenge", label: "Challenge provisional selection", body: { submissionId: review.ownSubmission } })}>Challenge provisional selection</button>}
        {review.disputes.length ? <ul className="vp-competition-list">{review.disputes.map(item => <li key={item.id}>
          <strong>{item.criterion ? `Criterion ${item.criterion}` : "Selection challenge"}</strong><span>{item.outcome ? label(item.outcome) : "Open"}</span>
          <p>{item.reason}</p>{item.counterargument && <p><strong>Sponsor response</strong> {item.counterargument}</p>}
          {item.ruling && <p><strong>Reviewer ruling</strong> {item.ruling}</p>}
          {sponsor && review.stage === "challenge" && !item.counterargument && <button className="vp-button-secondary" onClick={() =>
            startAction({ path: "counter", label: "Record counterargument", body: { disputeId: item.id } })}>Respond</button>}
          {judge && !item.outcome && <button className="vp-button-secondary" onClick={() => startAction({ path: "rule", label: "Record independent ruling", body: { disputeId: item.id },
            options: { key: "outcome", label: "Ruling", choices: item.criterion && !review.criteria.some(criterion => criterion.id === item.criterion && criterion.method === "sponsor-review@1")
              ? [{ value: "dismissed", label: "Dismiss based on available evidence" }]
              : [{ value: "upheld", label: "Uphold" }, { value: "dismissed", label: "Dismiss" }] } })}>Decide dispute</button>}
        </li>)}</ul> : <p>No disputes recorded.</p>}
      </section>
      {action && <form className="vp-panel vp-detail-section vp-competition-form" onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const option = action.options && data.get(action.options.key);
        void run(async () => {
          await marketRequest(action.path.startsWith("/") ? action.path : `${endpoint}/${action.path}`, { ...action.body, reason: data.get("reason"),
            ...(action.options && option ? { [action.options.key]: option } : {}) });
          setNotice(`${action.label} saved.`); setAction(undefined); await refresh();
        });
      }}><h2>{action.label}</h2>
        {action.options && <label className="vp-field">{action.options.label}<select name={action.options.key} required={!action.options.optional} defaultValue="">
          <option value="">Choose…</option>{action.options.choices.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>}
        <label className="vp-field">Reason<textarea name="reason" minLength={12} maxLength={2000} required /></label>
        <div className="vp-detail-actions"><button className="vp-button" disabled={busy}>Save to audit history</button>
          <button type="button" className="vp-button-secondary" onClick={() => setAction(undefined)} disabled={busy}>Cancel</button></div>
      </form>}
      <section className="vp-panel vp-detail-section"><h2>Settlement</h2>
        {settlement && <p>Chain status: {label(settlement.status)}</p>}
        {settlement?.events.length ? <ul className="vp-competition-list">{settlement.events.map(item => <li key={item.txHash}>
          <strong>{label(item.event)}</strong><span>Block {item.blockNumber}</span><code>{item.txHash}</code></li>)}</ul> : <p>No confirmed transactions to display.</p>}
        <div className="vp-detail-actions">
          {judge && <button className="vp-button" disabled={busy || review.disputes.some(item => !item.outcome) || review.candidates.some(item => item.eligibility === "pending")}
            onClick={() => startAction({ path: "finalize", label: "Finalize the resolution", body: {},
              ...(review.selection.method === "sponsor-choice" && (!review.nomination || !review.candidates.some(item => item.id === review.nomination?.id && item.eligibility === "eligible")
                || review.disputes.some(item => !item.criterion && item.outcome === "upheld")) ? { options: { key: "selection", label: "Select an eligible submission", optional: true,
                  choices: review.candidates.filter(item => item.eligibility === "eligible").map(item => ({ value: item.id, label: short(item.id) })) } } : {}) })}>Finalize resolution</button>}
          {review.activeReviewer && review.chainStatus === 1 && review.resolution && <button className="vp-button" disabled={busy} onClick={() => void run(async () => {
            const { provider, address } = await connectCompetitiveWallet();
            if (await provider.request({ method: "eth_chainId" }) !== "0x7a69") throw new Error("Select the local chain (31337) in your wallet.");
            const plan = await marketRequest<{ typedData: { domain: object; types: object; primaryType: string; message: object }; from: string }>(`${settlementPath}/plan`, {});
            if (plan.from !== address) throw new Error("Select the appointed reviewer wallet.");
            const typed = { ...plan.typedData, types: { ...plan.typedData.types, EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" },
              { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }] } };
            const signature = await provider.request({ method: "eth_signTypedData_v4", params: [address, JSON.stringify(typed)] });
            const { transaction } = await marketRequest<{ transaction: { to: string; data: string } }>(`${settlementPath}/plan`, { signature });
            await sendCompetitiveTransaction(provider, address, transaction);
            setNotice("Transaction mined. Refresh when the confirmation depth is reached."); await refresh();
          })}>Sign and settle</button>}
          <Link className="vp-text-button" href={participant ? "/workspace?view=discover&history=1" : sponsor ? "/workspace?view=competitive" : "/workspace?view=profile"}>Back to workspace</Link>
          <a className="vp-button-secondary" href={`${api}${endpoint}/history`} download={`vector-history-${id}.json`}>Export audit history</a>
        </div>
      </section>
    </>}
  </div>;
}
