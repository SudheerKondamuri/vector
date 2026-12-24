"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatChainLabel, isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import {
  classifyCriterionOutcome,
  formatRelativeTime,
  formatShortTimestamp,
  participantName,
  splitCriteriaByVerificationType,
  truncateHash,
} from "@/lib/app-data/selectors";
import type { ReviewView, SettlementView, SubmissionEvidenceView, TaskDetail, VerificationCorrection } from "@/lib/app-data/types";
import { useRouter } from "next/navigation";
import { useVectorApp } from "./app-provider";
import { AppointmentPage } from "./appointment-page";
import { CheckOutput } from "./check-terms";
import { CompareSubmissions, DecisionHistory, EligibilityLabel, Judgment, mayJudge } from "./compare-submissions";
import { DeliveredWork } from "./delivered-work";
import { EvidencePanel } from "./evidence-panel";
import { PaymentPanel } from "./payment-panel";
import { ProposalList } from "./proposals";
import { Revisions } from "./revisions";
import { replayCommands } from "@/lib/app-data/cli-commands";
import { AgreedTask } from "./task-body";
import {
  CopyTextButton,
  CriterionStatusLabel,
  HashDigest,
  ServiceConnectionNotice,
  StatusIndicator,
} from "./status-primitives";

const TABS = ["task", "proposals", "evidence", "review", "settlement"] as const;
type WorkbenchTab = (typeof TABS)[number];

const STAGE_LABELS: Record<ReviewView["stage"], string> = {
  submission: "Open for submissions",
  "sponsor-review": "Sponsor review",
  challenge: "Challenge window",
  primary: "Primary reviewer",
  backup: "Backup reviewer",
  "recovery-primary": "Recovery period: primary reviewer",
  "recovery-backup": "Recovery period: backup reviewer",
  unresolved: "Reviewer windows ended",
};

/** The review stage is time-based; once the escrow has a terminal receipt the settlement outcome is what matters. */
function stageDisplay(review: ReviewView, settlement: SettlementView) {
  if (settlement.status === "paid") return "Paid";
  if (settlement.status === "refunded") return "Refunded: nothing met every requirement";
  if (settlement.status === "unresolved-refunded") return "Refunded: a check could not be completed";
  if (settlement.status === "timeout-refunded") return "Refunded: not settled in time";
  if (settlement.status === "awaiting-reconciliation") return "Settled on chain";
  if (settlement.status === "unrecognized-chain-record") return "Chain record needs attention";
  if (review.chainStatus === 0) return "Waiting for the deposit";
  if (review.resolution) return "Outcome final";
  return STAGE_LABELS[review.stage] ?? review.stage;
}

/** `open`: the tab that a link asks for. Without one, the page opens where something can be done. */
export function TaskWorkbench({ taskId, open, onBack }: { taskId: string; open?: string | null; onBack: () => void }) {
  const router = useRouter();
  const { notify, reportChainId } = useVectorApp();

  const asked = TABS.find(item => item === open);
  const [tab, setTab] = useState<WorkbenchTab>(asked ?? "evidence");
  const tabChosen = useRef(Boolean(asked));
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const [review, setReview] = useState<ReviewView | null>(null);
  const [settlement, setSettlement] = useState<SettlementView | null>(null);
  /** A task that this account reviews and that has not opened yet. */
  const [unopened, setUnopened] = useState<TaskDetail | null>(null);

  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [submission, setSubmission] = useState<SubmissionEvidenceView | null>(null);
  const [subLoading, setSubLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Action form state
  const [retryReason, setRetryReason] = useState("");
  const [nominateId, setNominateId] = useState("");
  const [nominateReason, setNominateReason] = useState("");
  const [challengeCriterion, setChallengeCriterion] = useState("");
  const [challengeReason, setChallengeReason] = useState("");
  const [counterMap, setCounterMap] = useState<Record<string, string>>({});
  const [rulingMap, setRulingMap] = useState<Record<string, { outcome: "upheld" | "dismissed"; reason: string; basis: VerificationCorrection["basis"] }>>({});
  const [correctionDisposition, setCorrectionDisposition] = useState<"re-execute" | "unrecoverable">("re-execute");
  const [correctionBasis, setCorrectionBasis] = useState<VerificationCorrection["basis"]>("replay-mismatch");
  const [correctionReason, setCorrectionReason] = useState("");
  const [finalizeSelection, setFinalizeSelection] = useState("");
  const [finalizeReason, setFinalizeReason] = useState("");

  /** A task that is not open has no submissions to show. Its sponsor goes on to the draft or the deposit, a reviewer to their answer. */
  const beforeOpening = useCallback(async () => {
    const seen = await vectorApi.getDiscoveryTask(taskId).catch(() => null);
    if (seen && seen.task.status !== "unfunded") return false;
    if (seen?.eligibility.role === "reviewer") { setUnopened(seen); return true; }
    if (!await vectorApi.getSponsoredTask(taskId).catch(() => null)) return false;
    router.replace(`/workspace?view=compose&task=${encodeURIComponent(taskId)}`);
    return true;
  }, [router, taskId]);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await vectorApi.getReviewHistory(taskId);
      if (res.review.chainStatus === 0 && await beforeOpening()) return;
      // On first load, open the tab holding the caller's pending action instead of always starting on evidence.
      if (!tabChosen.current) {
        tabChosen.current = true;
        const a = res.review.actions;
        const terminal = ["paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(res.settlement.status);
        if (a.sign || a.release || (!terminal && ["ready", "signed", "unsigned", "refundable", "contradicted"].includes(res.settlement.progress.state))) setTab("settlement");
        else if (res.review.choosesParticipant && res.review.stage === "submission" && res.review.candidates.length === 0) setTab("proposals");
        else if (a.finalize || a.nominate || a.rule || a.counter || a.challenge) setTab("review");
        // Judging starts with reading the work, so it opens on the submissions. Before there are any, on what was agreed.
        else if (!res.review.candidates.length) setTab("task");
      }
      setReview(res.review);
      setSettlement(res.settlement);
      reportChainId(res.settlement.chainId);
      setSelectedSubId(prev => {
        if (prev && res.review.candidates.some(c => c.id === prev)) return prev;
        if (res.review.ownSubmission && res.review.candidates.some(c => c.id === res.review.ownSubmission)) {
          return res.review.ownSubmission;
        }
        return res.review.resolution?.winner ?? res.review.candidates[0]?.id ?? null;
      });
    } catch (err) {
      if (await beforeOpening()) return;
      setLoadError({
        message: (err as { status?: number }).status === 404 ? "It was cancelled, or this account has no part in it." : err instanceof Error ? err.message : "Try again in a moment.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [beforeOpening, reportChainId, taskId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const loadSubmission = useCallback(async (subId: string) => {
    setSubLoading(true);
    try {
      const res = await vectorApi.getSubmissionDetail(subId);
      setSubmission(res);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Unable to load submission evidence.");
    } finally {
      setSubLoading(false);
    }
  }, []);

  // An earlier submission of the selected participant, while the reader looks at it.
  const [earlier, setEarlier] = useState<{ of: string; id: string } | null>(null);
  const earlierId = earlier && earlier.of === selectedSubId ? earlier.id : null;

  useEffect(() => {
    if (selectedSubId) {
      void loadSubmission(earlierId ?? selectedSubId);
    } else {
      setSubmission(null);
    }
  }, [selectedSubId, earlierId, loadSubmission]);

  const selectedCandidate = useMemo(
    () => review?.candidates.find(c => c.id === selectedSubId) ?? null,
    [review, selectedSubId],
  );

  const criteriaSplit = useMemo(() => {
    if (!review || !selectedCandidate) return { automated: [], human: [] };
    if (!earlierId) return splitCriteriaByVerificationType(review.criteria, selectedCandidate.outcomes);
    // The review only judges the latest submission; an earlier one shows what was recorded for it.
    const results = submission?.submission.id === earlierId ? submission.receipts[0]?.results ?? [] : [];
    const judged = submission?.submission.id === earlierId ? submission.assessments : [];
    return splitCriteriaByVerificationType(review.criteria, [...results.filter(item => !judged.some(entry => entry.criterion === item.criterion)), ...judged.map(item => ({ criterion: item.criterion, status: item.outcome }))]);
  }, [review, selectedCandidate, earlierId, submission]);

  const hasInfraFault = useMemo(() => {
    if (submission?.verification?.status === "unresolved") return true;
    return criteriaSplit.automated.some(item => item.outcome && classifyCriterionOutcome(item.outcome.status).isInfrastructureError);
  }, [criteriaSplit.automated, submission]);

  const runAction = async (fn: () => Promise<void>, successMessage: string) => {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      notify(successMessage);
      await loadHistory();
      if (selectedSubId) await loadSubmission(selectedSubId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleExportEvidence = async () => {
    if (!selectedSubId) return;
    try {
      const bundle = await vectorApi.exportEvidenceBundle(selectedSubId);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `vector-evidence-${selectedSubId.slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify("Evidence replay bundle downloaded.");
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Unable to export evidence bundle.");
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:3000";

  if (loading) {
    return <div className="va-hint">Loading task…</div>;
  }

  if (unopened) return <AppointmentPage detail={unopened} onBack={onBack} />;

  if (loadError || !review || !settlement) {
    return (
      <div className="va-stack">
        <div>
          <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={onBack}>
            ← Workspace
          </button>
        </div>
        <ServiceConnectionNotice
          title={loadError?.unavailable ? "Tasks are unavailable right now" : "This task cannot be shown"}
          message={loadError?.message ?? "Try again in a moment."}
          onRetry={() => void loadHistory()}
          busy={loading}
        />
      </div>
    );
  }

  // Once the escrow has left the funded state, signing and the timeout refund no longer apply.
  const escrowSettled = ["awaiting-reconciliation", "paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(settlement.status);

  const name = (id: string) => participantName(review, id);
  const toJudge = earlierId ? [] : criteriaSplit.human.filter(item => mayJudge(review, item.outcome));
  const judge = (criterion: string, outcome: "passed" | "failed", reason: string) => runAction(async () => {
    const decision = { submissionId: selectedSubId!, criterion, outcome, reason };
    await (review.actions.assessIndependently ? vectorApi.recordReviewerAssessment(taskId, decision) : vectorApi.recordSponsorAssessment(taskId, decision));
  }, "Decision recorded.");
  const followUp = async () => {
    setBusy(true);
    setActionError(null);
    try {
      const { task } = await vectorApi.startFollowUp(taskId);
      notify("New draft created from the accepted work.");
      router.push(`/workspace?view=compose&task=${encodeURIComponent(task.id)}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "The new task could not be created.");
      setBusy(false);
    }
  };

  return (
    <div className="va-stack">
      <div className="va-page-bar" style={{ marginBottom: 4 }}>
        <div>
          <div style={{ marginBottom: 6 }}>
            <button type="button" className="va-btn va-btn-ghost va-btn-sm" style={{ paddingLeft: 0 }} onClick={onBack}>
              ← Workspace
            </button>
          </div>
          <h1 className="va-page-title">{review.title}</h1>
          <div className="va-row-meta" style={{ marginTop: 4 }}>
            <span>Your role: <strong style={{ color: "var(--va-ink)" }}>{review.role}</strong></span>
            <span>Stage: <strong style={{ color: "var(--va-ink)" }}>{stageDisplay(review, settlement)}</strong></span>
          </div>
        </div>
        <div className="va-actions-row">
          <div className="va-num" style={{ fontWeight: 600, fontSize: 16, marginRight: 8 }}>{settlement.reward.display}</div>
          <button type="button" className="va-btn" onClick={() => void loadHistory()} disabled={busy}>
            Refresh
          </button>
        </div>
      </div>

      {actionError && (
        <div className="va-callout" data-tone="fail" role="alert">
          <div>{actionError}</div>
        </div>
      )}

      <div className="va-tabs" role="tablist">
        <button type="button" role="tab" className="va-tab" data-active={tab === "task"} onClick={() => setTab("task")}>
          The task
        </button>
        {review.choosesParticipant && (
          <button type="button" role="tab" className="va-tab" data-active={tab === "proposals"} onClick={() => setTab("proposals")}>
            Proposals
          </button>
        )}
        <button type="button" role="tab" className="va-tab" data-active={tab === "evidence"} onClick={() => setTab("evidence")}>
          Submissions
          <span className="va-tab-count">{review.candidates.length}</span>
        </button>
        <button type="button" role="tab" className="va-tab" data-active={tab === "review"} onClick={() => setTab("review")}>
          Review & disputes
          {review.disputes.length > 0 && <span className="va-tab-count">{review.disputes.length}</span>}
        </button>
        <button type="button" role="tab" className="va-tab" data-active={tab === "settlement"} onClick={() => setTab("settlement")}>
          Payment
        </button>
      </div>

      {tab === "task" && <AgreedTask taskId={taskId} participant={review.role === "participant"} />}
      {tab === "proposals" && <ProposalList taskId={taskId} open={review.stage === "submission"} onChanged={notify} />}

      {/* ── TAB 1: PURPOSE-BUILT VERIFICATION & EVIDENCE INSPECTOR ─────────── */}
      {tab === "evidence" && (
        <div className="va-stack">
          {review.candidates.length === 0 ? (
            <div className="va-empty-state">
              <h2 className="va-empty-title">No submissions recorded yet</h2>
              <p className="va-empty-body">
                Submitted artifacts and their reproducible verification receipts will appear here as soon as participants submit work.
              </p>
            </div>
          ) : (
            <>
              {review.role === "sponsor" && settlement.status === "paid" && selectedSubId === review.resolution?.winner && (
                <div className="va-callout" data-tone="pass">
                  <div style={{ flex: 1 }}>
                    <div className="va-callout-title">You accepted and paid for this work</div>
                    <div>Download it below, bring it into your repository, or start another task from it.</div>
                  </div>
                  <button type="button" className="va-btn va-btn-primary va-btn-sm" disabled={busy} onClick={() => void followUp()}>Start a follow-up task</button>
                </div>
              )}
              <div className="va-segmented" role="group" aria-label="Select submission">
                {review.candidates.map(cand => (
                  <button
                    key={cand.id}
                    type="button"
                    className="va-seg-btn"
                    data-active={cand.id === selectedSubId}
                    aria-pressed={cand.id === selectedSubId}
                    onClick={() => setSelectedSubId(cand.id)}
                  >
                    {name(cand.id)} <EligibilityLabel value={cand.eligibility} />
                  </button>
                ))}
              </div>

              {selectedSubId && (
                <Revisions key={selectedSubId} taskId={taskId} open={review.stage === "submission"} revisions={review.revisions[selectedSubId] ?? []} maxRevisions={review.maxRevisions} shown={earlierId ?? selectedSubId}
                  own={review.ownSubmission === selectedSubId} mayRequest={review.actions.requestChanges && selectedCandidate?.eligibility !== undefined && !(review.selection.method === "first-valid" && selectedCandidate.eligibility === "eligible")}
                  criteria={review.criteria} onShow={id => setEarlier(id === selectedSubId ? null : { of: selectedSubId, id })}
                  onRequested={() => { notify("Request sent. The participant can now read it."); void loadHistory(); }} />
              )}

              {subLoading || !submission || !selectedCandidate ? (
                <div className="va-hint">Loading submission evidence…</div>
              ) : (
                <>
                <DeliveredWork
                  taskId={taskId}
                  submission={submission}
                  entries={review.candidates.map(cand => ({ id: cand.id, label: name(cand.id) }))}
                  onError={setActionError}
                />
                {toJudge.length > 0 && (
                  <div className="va-callout" data-tone="accent">
                    <div style={{ flex: 1 }}>{toJudge.length === 1 ? "One requirement is" : `${toJudge.length} requirements are`} yours to decide for this submission, after you have read the work.</div>
                    <a className="va-btn va-btn-sm" href="#decide">Go to the decision</a>
                  </div>
                )}
                  <div className="va-stack">
                    {hasInfraFault && (
                      <div className="va-callout" data-tone="infra" role="alert">
                        <div className="va-stack-sm" style={{ width: "100%" }}>
                          <div className="va-callout-title">
                            Verification infrastructure fault — not a failed criterion
                          </div>
                          <div>
                            {submission.verification?.lastError ||
                              "Automated verification did not complete cleanly due to an execution or environment fault."}
                          </div>
                          {submission.verification?.guidance && (
                            <div style={{ fontSize: 12.5 }}>{submission.verification.guidance}</div>
                          )}
                          <div style={{ fontSize: 12.5 }}>
                            Round {submission.verification?.round ?? 1} / {submission.verification?.maxRounds ?? 1} · Attempts{" "}
                            {submission.verification?.roundAttempts ?? 0} / {submission.verification?.maxRoundAttempts ?? 0}
                            {submission.verification?.retriesRemaining !== null && submission.verification?.retriesRemaining !== undefined
                              ? ` · ${submission.verification.retriesRemaining} manual retries remaining`
                              : ""}
                          </div>
                          {submission.verification?.retriesRemaining !== 0 && !submission.verification?.unrecoverable && !submission.supersededBy && (
                            <form
                              style={{ display: "flex", gap: 8, marginTop: 4 }}
                              onSubmit={e => {
                                e.preventDefault();
                                void runAction(
                                  () => vectorApi.retryVerification(submission.submission.id, retryReason || "Operator requested verification retry").then(() => setRetryReason("")),
                                  "Verification retry queued.",
                                );
                              }}
                            >
                              <input
                                className="va-input"
                                style={{ height: 32 }}
                                required
                                placeholder="Reason for retrying verification…"
                                value={retryReason}
                                onChange={e => setRetryReason(e.target.value)}
                              />
                              <button type="submit" className="va-btn va-btn-primary va-btn-sm" disabled={busy}>
                                Retry verification
                              </button>
                            </form>
                          )}
                        </div>
                      </div>
                    )}

                    {criteriaSplit.automated.length > 0 && (
                      <section className="va-pane va-pane-pad va-stack-sm">
                        <h2 className="va-section-title">Checked automatically</h2>
                        <div className="va-stack-sm">
                          {criteriaSplit.automated.map(({ criterion, outcome }) => {
                            const receiptResult = submission.receipts
                              .flatMap(r => r.results)
                              .find(r => r.criterion === criterion.id);
                            return (
                              <div key={criterion.id} style={{ padding: "12px 14px", border: "1px solid var(--va-border)", borderRadius: 6 }}>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                                  <div>
                                    <strong>{criterion.id}</strong>{" "}
                                    <span className="va-mono" style={{ color: "var(--va-ink-muted)" }}>{criterion.method}</span>
                                  </div>
                                  <CriterionStatusLabel status={outcome?.status ?? "not-evaluated"} />
                                </div>
                                <div style={{ fontSize: 13, color: "var(--va-ink-secondary)", marginTop: 4 }}>{criterion.description}</div>
                                {receiptResult?.summary && (
                                  <div className="va-hint" style={{ marginTop: 6, color: "var(--va-ink)" }}>{receiptResult.summary}</div>
                                )}
                                {outcome?.metric !== undefined && (
                                  <div className="va-hint va-num" style={{ marginTop: 4 }}>Measured metric: <strong>{outcome.metric}</strong></div>
                                )}
                                <CheckOutput criterion={criterion} submission={submission} />
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    {criteriaSplit.human.length > 0 && (
                      <section id="decide" className="va-pane va-pane-pad va-stack-sm" style={{ scrollMarginTop: 80 }}>
                        <h2 className="va-section-title">Decided by people</h2>
                        <div className="va-stack-sm">
                          {criteriaSplit.human.map(({ criterion, outcome }) => {
                            const sponsorNote = submission.assessments.find(a => a.criterion === criterion.id);
                            const reviewerNote = submission.reviewerAssessments.find(a => a.criterion === criterion.id);
                            return (
                              <div key={criterion.id} style={{ padding: "12px 14px", border: "1px solid var(--va-border)", borderRadius: 6 }}>
                                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                                  <strong>{criterion.id}</strong>
                                  <CriterionStatusLabel status={outcome?.status ?? "pending-human-review"} />
                                </div>
                                <div style={{ fontSize: 13, color: "var(--va-ink-secondary)", marginTop: 4 }}>{criterion.description}</div>
                                {sponsorNote && (
                                  <div className="va-hint" style={{ marginTop: 6 }}>
                                    Sponsor ({sponsorNote.outcome}): {sponsorNote.reason}
                                  </div>
                                )}
                                {reviewerNote && (
                                  <div className="va-hint" style={{ marginTop: 4, color: "var(--va-accent)" }}>
                                    Independent reviewer ({reviewerNote.outcome}, superseding): {reviewerNote.reason}
                                  </div>
                                )}
                                {toJudge.some(item => item.criterion.id === criterion.id) && (
                                  <Judgment key={`${selectedSubId}-${criterion.id}`} name={name(selectedSubId!)} about={criterion.id} busy={busy} onRecord={(result, reason) => judge(criterion.id, result, reason)} />
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    )}

                    <EvidencePanel submission={submission} onExport={() => void handleExportEvidence()} />
                  </div>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* ── TAB 2: REVIEW, DISPUTES & CHRONOLOGICAL AUDIT TRAIL ───────────── */}
      {tab === "review" && (
        <div className="va-stack">
          <CompareSubmissions review={review} onOpen={id => { setSelectedSubId(id); setTab("evidence"); }} />

          {/* Role-specific action controls strictly gated by backend permissions */}
          <div className="va-grid-2">
            {review.actions.nominate && (
              <form
                className="va-pane va-pane-pad va-stack-sm"
                onSubmit={e => {
                  e.preventDefault();
                  void runAction(
                    () => vectorApi.nominateWinner(taskId, { submissionId: nominateId, reason: nominateReason }).then(() => setNominateReason("")),
                    "Your choice is recorded.",
                  );
                }}
              >
                <h3 className="va-section-title">Choose the winner</h3>
                <select className="va-select" aria-label="Winner" required value={nominateId} onChange={e => setNominateId(e.target.value)}>
                  <option value="">Choose a submission that meets every requirement</option>
                  {review.candidates.filter(c => c.eligibility === "eligible").map(c => (
                    <option key={c.id} value={c.id}>{name(c.id)}</option>
                  ))}
                </select>
                <textarea
                  className="va-textarea"
                  rows={2}
                  required
                  aria-label="Why this submission"
                  placeholder="Why this submission, under the rules you set? Participants can contest the choice."
                  value={nominateReason}
                  onChange={e => setNominateReason(e.target.value)}
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Record your choice</button>
              </form>
            )}

            {review.actions.challenge && review.ownSubmission && (
              <form
                className="va-pane va-pane-pad va-stack-sm"
                onSubmit={e => {
                  e.preventDefault();
                  void runAction(
                    () =>
                      vectorApi
                        .openChallenge(taskId, {
                          submissionId: review.ownSubmission!,
                          criterion: challengeCriterion || undefined,
                          reason: challengeReason,
                        })
                        .then(() => setChallengeReason("")),
                    review.reviewed ? "Contested. A reviewer decides." : "Contested. The check runs again.",
                  );
                }}
              >
                <h3 className="va-section-title">Contest a result</h3>
                {!review.reviewed && <div className="va-hint">This agreement has no reviewers. The check runs once more on the same files, and that result stands.</div>}
                <select className="va-select" aria-label="What you contest" required={!review.reviewed} value={challengeCriterion} onChange={e => setChallengeCriterion(e.target.value)}>
                  {review.reviewed ? <option value="">The choice of the winner</option> : <option value="">Choose a result…</option>}
                  {review.criteria.filter(c => review.reviewed || c.method !== "sponsor-review@1").map(c => (
                    <option key={c.id} value={c.id}>{c.description || c.id}</option>
                  ))}
                </select>
                <textarea
                  className="va-textarea"
                  rows={2}
                  required
                  aria-label="Why it is wrong"
                  placeholder="Say what is wrong and where the evidence shows it."
                  value={challengeReason}
                  onChange={e => setChallengeReason(e.target.value)}
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Contest</button>
              </form>
            )}

            {review.actions.correct && selectedSubId && (
              <form
                className="va-pane va-pane-pad va-stack-sm"
                onSubmit={e => {
                  e.preventDefault();
                  void runAction(
                    () =>
                      vectorApi
                        .correctVerification(taskId, {
                          submissionId: selectedSubId,
                          disposition: correctionDisposition,
                          basis: correctionBasis,
                          reason: correctionReason,
                        })
                        .then(() => setCorrectionReason("")),
                    "Verification correction recorded.",
                  );
                }}
              >
                <h3 className="va-section-title">Automated evidence correction</h3>
                <div className="va-hint">Only for demonstrably incorrect automated evidence. It re-runs verification of the same bytes or leaves the result unresolved; it never sets a result.</div>
                <label className="va-label" htmlFor="correction-submission">Submission</label>
                <select id="correction-submission" className="va-select" value={selectedSubId} onChange={e => setSelectedSubId(e.target.value)}>
                  {review.candidates.map(c => (
                    <option key={c.id} value={c.id}>{name(c.id)}</option>
                  ))}
                </select>
                <div className="va-grid-2">
                  <select className="va-select" aria-label="Correction" value={correctionDisposition} onChange={e => setCorrectionDisposition(e.target.value as "re-execute" | "unrecoverable")}>
                    <option value="re-execute">Invalidate & re-execute</option>
                    <option value="unrecoverable">Declare unrecoverable</option>
                  </select>
                  <select className="va-select" aria-label="Basis" value={correctionBasis} onChange={e => setCorrectionBasis(e.target.value as VerificationCorrection["basis"])}>
                    <option value="replay-mismatch">Replay mismatch</option>
                    <option value="environment-defect">Environment defect</option>
                    <option value="adapter-defect">Adapter defect</option>
                    <option value="infrastructure-defect">Infrastructure defect</option>
                  </select>
                </div>
                <textarea
                  className="va-textarea"
                  rows={2}
                  required
                  aria-label="Correction reason"
                  placeholder="Document the reproduction discrepancy or defect…"
                  value={correctionReason}
                  onChange={e => setCorrectionReason(e.target.value)}
                />
                <button type="submit" className="va-btn" disabled={busy}>Record correction</button>
              </form>
            )}

            {review.actions.finalize && (
              <form
                className="va-pane va-pane-pad va-stack-sm"
                onSubmit={e => {
                  e.preventDefault();
                  void runAction(
                    () =>
                      vectorApi
                        .finalizeResolution(taskId, {
                          // Objective lane: the reason is an optional note, not part of the canonical resolution.
                          reason: review.lane === "objective" && !finalizeReason.trim() ? undefined : finalizeReason,
                          selection: finalizeSelection || undefined,
                        })
                        .then(() => setFinalizeReason("")),
                    "The outcome is final.",
                  );
                }}
              >
                <h3 className="va-section-title">Make the outcome final</h3>
                <div className="va-hint">
                  {review.current?.winner
                    ? <>By the rules of the agreement the winner is {name(review.current.winner)}.</>
                    : review.choosing
                      ? "Choose the submission that meets the sponsor's rules best. The sponsor made no choice that stands."
                      : review.current?.status === "pending"
                      ? "A check that decides the outcome could not be completed, so the reward goes back to the sponsor."
                      : "No submission meets every requirement, so the reward goes back to the sponsor."}
                </div>
                {review.lane === "objective" && <div className="va-hint">It follows from the automatic checks. After this, either reviewer can sign it.</div>}
                {review.choosing && (
                  <>
                    <label className="va-label" htmlFor="finalize-selection">Winner</label>
                    <select id="finalize-selection" className="va-select" required value={finalizeSelection} onChange={e => setFinalizeSelection(e.target.value)}>
                      <option value="">Choose…</option>
                      {review.candidates.filter(c => c.eligibility === "eligible").map(c => (
                        <option key={c.id} value={c.id}>{name(c.id)}</option>
                      ))}
                    </select>
                  </>
                )}
                <textarea
                  className="va-textarea"
                  rows={2}
                  required={review.lane !== "objective"}
                  aria-label={review.lane === "objective" ? "Note (optional)" : "Resolution rationale"}
                  placeholder={review.lane === "objective" ? "A note for the participants. It is optional." : "Why this outcome follows from the agreement and the evidence."}
                  value={finalizeReason}
                  onChange={e => setFinalizeReason(e.target.value)}
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Make it final</button>
              </form>
            )}
          </div>

          {/* Open & ruled disputes */}
          <section className="va-pane va-pane-pad va-stack-sm">
            <h2 className="va-section-title">Disputes & rulings ({review.disputes.length})</h2>
            {review.disputes.length === 0 ? (
              <div className="va-hint">No disputes filed on this agreement.</div>
            ) : (
              <div className="va-stack-sm">
                {review.disputes.map(d => {
                  const rulingDraft = rulingMap[d.id] ?? { outcome: "dismissed" as const, reason: "", basis: "replay-mismatch" as const };
                  return (
                    <div key={d.id} style={{ padding: 14, border: "1px solid var(--va-border)", borderRadius: 6 }} className="va-stack-sm">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
                        <div>
                          <strong>{d.kind} challenge</strong>{" "}
                          <span style={{ color: "var(--va-ink-muted)" }}>
                            {name(d.submissionId)}{d.criterion ? ` · ${d.criterion}` : ""}
                          </span>
                        </div>
                        <StatusIndicator
                          label={d.outcome ?? (d.lapsed ? "Lapsed without a ruling" : "Open")}
                          tone={d.outcome === "upheld" ? "pass" : d.outcome === "dismissed" || d.lapsed ? "neutral" : "warn"}
                        />
                      </div>
                      <div style={{ fontSize: 13.5 }}>{d.reason}</div>
                      {d.counterargument && (
                        <div className="va-pane-soft" style={{ padding: "8px 12px", fontSize: 13 }}>
                          <strong>Sponsor counterargument:</strong> {d.counterargument}
                        </div>
                      )}
                      {d.ruling && (
                        <div className="va-callout" data-tone={d.outcome === "upheld" ? "pass" : "neutral"}>
                          <div><strong>Reviewer ruling ({d.outcome}):</strong> {d.ruling}</div>
                        </div>
                      )}

                      {review.actions.counter && !d.counterargument && !d.outcome && !d.lapsed && (
                        <form
                          style={{ display: "flex", gap: 8 }}
                          onSubmit={e => {
                            e.preventDefault();
                            const text = counterMap[d.id]?.trim();
                            if (!text) return;
                            void runAction(() => vectorApi.counterChallenge(taskId, { disputeId: d.id, reason: text }), "Counterargument recorded.");
                          }}
                        >
                          <input
                            className="va-input"
                            required
                            placeholder="Submit sponsor counterargument…"
                            value={counterMap[d.id] ?? ""}
                            onChange={e => setCounterMap(prev => ({ ...prev, [d.id]: e.target.value }))}
                          />
                          <button type="submit" className="va-btn va-btn-sm" disabled={busy}>Counter</button>
                        </form>
                      )}

                      {review.actions.rule && !d.outcome && !d.lapsed && (
                        <form
                          className="va-stack-sm"
                          style={{ paddingTop: 8, borderTop: "1px solid var(--va-border)" }}
                          onSubmit={e => {
                            e.preventDefault();
                            void runAction(
                              () =>
                                vectorApi.ruleDispute(taskId, {
                                  disputeId: d.id,
                                  outcome: rulingDraft.outcome,
                                  reason: rulingDraft.reason,
                                  basis: rulingDraft.outcome === "upheld" ? rulingDraft.basis : undefined,
                                }).then(() => undefined),
                              "Dispute ruling recorded.",
                            );
                          }}
                        >
                          <div className="va-grid-2">
                            <select
                              className="va-select"
                              value={rulingDraft.outcome}
                              onChange={e =>
                                setRulingMap(prev => ({
                                  ...prev,
                                  [d.id]: { ...rulingDraft, outcome: e.target.value as "upheld" | "dismissed" },
                                }))
                              }
                            >
                              <option value="dismissed">Dismiss challenge</option>
                              <option value="upheld">Uphold challenge</option>
                            </select>
                            <input
                              className="va-input"
                              required
                              placeholder="Ruling rationale…"
                              value={rulingDraft.reason}
                              onChange={e =>
                                setRulingMap(prev => ({
                                  ...prev,
                                  [d.id]: { ...rulingDraft, reason: e.target.value },
                                }))
                              }
                            />
                          </div>
                          <div>
                            <button type="submit" className="va-btn va-btn-primary va-btn-sm" disabled={busy}>Record ruling</button>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Decision Audit Trail */}
          {review.audit?.decisions && review.audit.decisions.length > 0 && <DecisionHistory review={review} decisions={review.audit.decisions} />}
        </div>
      )}

      {tab === "settlement" && (
        <PaymentPanel taskId={taskId} review={review} settlement={settlement} busy={busy} name={name} run={(action, done) => void runAction(() => action().then(() => undefined), done)} />
      )}
    </div>
  );
}
