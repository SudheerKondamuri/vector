"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatChainLabel, isServiceUnavailableError, vectorApi } from "@/lib/app-data/client";
import {
  classifyCriterionOutcome,
  formatRelativeTime,
  formatShortTimestamp,
  splitCriteriaByVerificationType,
  truncateHash,
} from "@/lib/app-data/selectors";
import type { ReviewView, SettlementView, SubmissionEvidenceView, VerificationCorrection } from "@/lib/app-data/types";
import { useRouter } from "next/navigation";
import { useVectorApp } from "./app-provider";
import { CheckOutput } from "./check-terms";
import { DeliveredWork } from "./delivered-work";
import { ProposalList } from "./proposals";
import { Revisions } from "./revisions";
import { replayCommands } from "@/lib/app-data/cli-commands";
import {
  CopyTextButton,
  CriterionStatusLabel,
  HashDigest,
  ServiceConnectionNotice,
  StatusIndicator,
} from "./status-primitives";

type WorkbenchTab = "proposals" | "evidence" | "review" | "settlement";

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
  if (settlement.status === "refunded") return "Refunded: no eligible submission";
  if (settlement.status === "unresolved-refunded") return "Refunded: verification unresolved";
  if (settlement.status === "timeout-refunded") return "Refunded after the settlement timeout";
  if (settlement.status === "awaiting-reconciliation") return "Settled on chain, awaiting reconciliation";
  if (settlement.status === "unrecognized-chain-record") return "Chain record needs attention";
  return STAGE_LABELS[review.stage] ?? review.stage;
}

export function TaskWorkbench({ taskId, onBack }: { taskId: string; onBack: () => void }) {
  const router = useRouter();
  const { notify, reportChainId } = useVectorApp();

  const [tab, setTab] = useState<WorkbenchTab>("evidence");
  const tabChosen = useRef(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; unavailable: boolean } | null>(null);
  const [review, setReview] = useState<ReviewView | null>(null);
  const [settlement, setSettlement] = useState<SettlementView | null>(null);

  const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
  const [submission, setSubmission] = useState<SubmissionEvidenceView | null>(null);
  const [subLoading, setSubLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Action form state
  const [retryReason, setRetryReason] = useState("");
  const [assessCriterion, setAssessCriterion] = useState("");
  const [assessOutcome, setAssessOutcome] = useState<"passed" | "failed">("passed");
  const [assessReason, setAssessReason] = useState("");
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

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await vectorApi.getReviewHistory(taskId);
      // On first load, open the tab holding the caller's pending action instead of always starting on evidence.
      if (!tabChosen.current) {
        tabChosen.current = true;
        const a = res.review.actions;
        const terminal = ["paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(res.settlement.status);
        if (a.sign || (!terminal && (res.settlement.authorization || res.settlement.fallback.available))) setTab("settlement");
        else if (res.review.choosesParticipant && res.review.stage === "submission" && res.review.candidates.length === 0) setTab("proposals");
        else if (a.finalize || a.nominate || a.rule || a.counter || a.challenge) setTab("review");
        // Judging starts with reading the work, so it opens on the submissions.
      }
      setReview(res.review);
      setSettlement(res.settlement);
      reportChainId(res.settlement.chainId);
      setSelectedSubId(prev => {
        if (prev && res.review.candidates.some(c => c.id === prev)) return prev;
        if (res.review.ownSubmission && res.review.candidates.some(c => c.id === res.review.ownSubmission)) {
          return res.review.ownSubmission;
        }
        return res.review.candidates[0]?.id ?? null;
      });
      const firstHuman = res.review.criteria.find(c => c.method === "sponsor-review@1");
      if (firstHuman && !assessCriterion) setAssessCriterion(firstHuman.id);
    } catch (err) {
      // A deep link (notification, shared URL) may point at a task that has no review record yet: send the sponsor to
      // the agreement builder or funding step, and an appointed reviewer to the appointment they still have to accept.
      const status = (err as { status?: number }).status;
      if (status === 404 || status === 409) {
        const [sponsored, appointments] = await Promise.all([
          vectorApi.getSponsoredTask(taskId).catch(() => null),
          vectorApi.listAppointments().catch(() => null),
        ]);
        const phase = sponsored?.task.lifecycle.phase;
        if (sponsored && (sponsored.task.state !== "committed" || phase === "awaiting-funding" || phase === "funding-unconfirmed" || phase === "funding-lapsed")) {
          router.replace(`/workspace?view=compose&task=${encodeURIComponent(taskId)}`);
          return;
        }
        if (appointments?.appointments.some(item => item.id === taskId && !item.accepted)) {
          router.replace(`/workspace?view=profile&appointment=${encodeURIComponent(taskId)}`);
          return;
        }
      }
      setLoadError({
        message: err instanceof Error ? err.message : "Unable to load task workbench.",
        unavailable: isServiceUnavailableError(err),
      });
    } finally {
      setLoading(false);
    }
  }, [assessCriterion, reportChainId, router, taskId]);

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
    return <div className="va-hint">Loading agreement workbench…</div>;
  }

  if (loadError || !review || !settlement) {
    return (
      <div className="va-stack">
        <div>
          <button type="button" className="va-btn va-btn-ghost va-btn-sm" onClick={onBack}>
            ← Workspace
          </button>
        </div>
        <ServiceConnectionNotice
          title={loadError?.unavailable ? "Verification & review storage is offline" : "Unable to load agreement workbench"}
          message={loadError?.message || "Agreement history could not be retrieved."}
          onRetry={() => void loadHistory()}
          busy={loading}
        />
      </div>
    );
  }

  // Once the escrow has left the funded state, signing and the timeout refund no longer apply.
  const escrowSettled = ["awaiting-reconciliation", "paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(settlement.status);

  const humanCriteria = review.criteria.filter(c => c.method === "sponsor-review@1");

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
            <span>{formatChainLabel(settlement.chainId)}</span>
            <HashDigest hash={review.manifestHash} leading={8} trailing={6} />
          </div>
        </div>
        <div className="va-actions-row">
          {review.reward && <div className="va-num" style={{ fontWeight: 600, fontSize: 16, marginRight: 8 }}>{review.reward.display}</div>}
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
          Settlement
        </button>
      </div>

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
              <div className="va-segmented" role="tablist" aria-label="Select submission">
                {review.candidates.map((cand, idx) => (
                  <button
                    key={cand.id}
                    type="button"
                    className="va-seg-btn"
                    data-active={cand.id === selectedSubId}
                    onClick={() => setSelectedSubId(cand.id)}
                  >
                    <span className="va-mono">#{idx + 1} {cand.id.slice(0, 8)}</span>
                    <span style={{ color: cand.eligibility === "eligible" ? "var(--va-pass)" : cand.eligibility === "ineligible" ? "var(--va-fail)" : "var(--va-warn)" }}>
                      · {cand.eligibility}
                    </span>
                  </button>
                ))}
              </div>

              {selectedSubId && (
                <Revisions key={selectedSubId} taskId={taskId} revisions={review.revisions[selectedSubId] ?? []} maxRevisions={review.maxRevisions} shown={earlierId ?? selectedSubId}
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
                  entries={review.candidates.map((cand, idx) => ({ id: cand.id, label: `#${idx + 1} ${cand.id.slice(0, 8)}` }))}
                  onError={setActionError}
                />
                {!earlierId && (review.actions.assess || review.actions.assessIndependently) && humanCriteria.length > 0 && (
                  <div className="va-callout" data-tone="accent">
                    <div style={{ flex: 1 }}>{humanCriteria.length === 1 ? "One requirement is" : `${humanCriteria.length} requirements are`} yours to judge for this submission.</div>
                    <button type="button" className="va-btn va-btn-primary va-btn-sm" onClick={() => setTab("review")}>Record your judgment</button>
                  </div>
                )}
                <div className="va-split-wide">
                  {/* Left: Automated vs Human Criteria + Artifacts */}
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

                    {/* Automated Verification Checks */}
                    <section className="va-pane va-pane-pad va-stack-sm">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <h2 className="va-section-title">Automated verification checks</h2>
                        <span className="va-hint">{criteriaSplit.automated.length} automated</span>
                      </div>

                      {criteriaSplit.automated.length === 0 ? (
                        <div className="va-hint">This agreement has no automated criteria.</div>
                      ) : (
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
                      )}
                    </section>

                    {/* Human Review Criteria */}
                    <section className="va-pane va-pane-pad va-stack-sm">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <h2 className="va-section-title">Human review criteria</h2>
                        <span className="va-hint">{criteriaSplit.human.length} human-assessed</span>
                      </div>

                      {criteriaSplit.human.length === 0 ? (
                        <div className="va-hint">All acceptance criteria on this agreement are automated.</div>
                      ) : (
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
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </section>

                  </div>

                  {/* Right: Dark Obsidian Cryptographic Provenance & Replay Pane */}
                  <aside className="va-obsidian va-stack va-sticky">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <h2 className="va-obsidian-title">Cryptographic provenance & replay</h2>
                      <button type="button" className="va-btn va-btn-sm" onClick={() => void handleExportEvidence()}>
                        Export bundle
                      </button>
                    </div>

                    <div className="va-stack-sm" style={{ fontSize: 12.5 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span className="va-obsidian-muted">Submission ID</span>
                        <span className="va-mono">{truncateHash(submission.submission.id, 10, 6)}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span className="va-obsidian-muted">Manifest digest</span>
                        <span className="va-mono">{truncateHash(submission.manifestHash, 10, 6)}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span className="va-obsidian-muted">Current evidence hash</span>
                        <span className="va-mono">{truncateHash(submission.verification?.currentEvidence, 10, 6)}</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <span className="va-obsidian-muted">Verification job</span>
                        <span className="va-mono">{submission.verification?.status ?? submission.job.status}</span>
                      </div>
                    </div>

                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                        <span className="va-obsidian-muted">Offline CLI replay</span>
                        <CopyTextButton value={replayCommands(submission.submission.id)} label="Copy" />
                      </div>
                      <pre className="va-code-block">{replayCommands(submission.submission.id)}</pre>
                    </div>

                    {submission.verification?.attempts && submission.verification.attempts.length > 0 && (
                      <div className="va-stack-sm">
                        <div className="va-obsidian-muted">Verification attempts & receipts</div>
                        {submission.verification.attempts.map((att, idx) => (
                          <div
                            key={`${att.round}-${att.attempt}-${idx}`}
                            style={{
                              padding: "9px 11px",
                              borderRadius: 6,
                              background: "var(--va-dark-surface)",
                              border: "1px solid var(--va-dark-border)",
                              fontSize: 12,
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between" }}>
                              <span className="va-mono">Round {att.round} · Attempt {att.attempt}</span>
                              <span style={{ color: att.invalidated ? "#f28b96" : att.current ? "#6be0b2" : "var(--va-dark-muted)" }}>
                                {att.invalidated ? "invalidated" : att.current ? "current" : att.outcome}
                              </span>
                            </div>
                            {att.evidenceHash && (
                              <div className="va-mono va-obsidian-muted" style={{ marginTop: 3 }}>
                                {truncateHash(att.evidenceHash, 12, 8)}
                              </div>
                            )}
                            {att.diagnostic && (
                              <div style={{ color: "#f6c978", marginTop: 4 }}>{att.diagnostic}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {submission.verification?.corrections && submission.verification.corrections.length > 0 && (
                      <div className="va-stack-sm">
                        <div className="va-obsidian-muted">Evidence corrections</div>
                        {submission.verification.corrections.map(corr => (
                          <div key={corr.sequence} style={{ padding: "8px 10px", background: "var(--va-dark-surface)", borderRadius: 6, fontSize: 12 }}>
                            <div style={{ fontWeight: 600 }}>#{corr.sequence} · {corr.disposition} ({corr.basis})</div>
                            <div className="va-obsidian-muted" style={{ marginTop: 2 }}>{corr.reason}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </aside>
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
          {/* Candidate comparison matrix */}
          <section className="va-pane va-pane-pad va-stack-sm">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
              <h2 className="va-section-title">Candidate eligibility & outcome matrix</h2>
              <div className="va-hint">
                Selection rule: <strong>{review.selection.method}</strong>
                {review.resolution?.winner
                  ? ` · Final winner ${review.resolution.winner.slice(0, 8)}`
                  : review.nomination
                    ? ` · Nominated ${review.nomination.id.slice(0, 8)}`
                    : ""}
              </div>
            </div>

            <div className="va-table-wrap">
              <table className="va-table">
                <thead>
                  <tr>
                    <th>Submission</th>
                    <th>Eligibility</th>
                    {review.criteria.map(crit => (
                      <th key={crit.id}>{crit.id}</th>
                    ))}
                    <th>Submitted</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {review.candidates.map(cand => (
                    <tr key={cand.id}>
                      <td className="va-mono">{cand.id.slice(0, 8)}</td>
                      <td>
                        <StatusIndicator
                          label={cand.eligibility}
                          tone={cand.eligibility === "eligible" ? "pass" : cand.eligibility === "ineligible" ? "fail" : "warn"}
                        />
                      </td>
                      {review.criteria.map(crit => {
                        const out = cand.outcomes.find(o => o.criterion === crit.id);
                        return (
                          <td key={crit.id}>
                            <CriterionStatusLabel status={out?.status ?? "not-evaluated"} />
                          </td>
                        );
                      })}
                      <td className="va-num" style={{ color: "var(--va-ink-muted)" }}>{formatShortTimestamp(cand.at)}</td>
                      <td>
                        {cand.id === (review.resolution?.winner ?? review.current?.winner) ? (
                          <StatusIndicator label={review.resolution ? "Winner (frozen)" : "Computed winner"} tone="pass" />
                        ) : (
                          <span className="va-hint">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Role-specific action controls strictly gated by backend permissions */}
          <div className="va-grid-2">
            {(review.actions.assess || review.actions.assessIndependently) && humanCriteria.length > 0 && (
              <form
                className="va-pane va-pane-pad va-stack-sm"
                onSubmit={e => {
                  e.preventDefault();
                  const targetSub = selectedSubId || review.candidates[0]?.id;
                  if (!targetSub) return;
                  void runAction(
                    () =>
                      review.actions.assessIndependently
                        ? vectorApi.recordReviewerAssessment(taskId, {
                            submissionId: targetSub,
                            criterion: assessCriterion || humanCriteria[0].id,
                            outcome: assessOutcome,
                            reason: assessReason,
                          })
                        : vectorApi.recordSponsorAssessment(taskId, {
                            submissionId: targetSub,
                            criterion: assessCriterion || humanCriteria[0].id,
                            outcome: assessOutcome,
                            reason: assessReason,
                          }),
                    "Human criterion assessment recorded.",
                  );
                }}
              >
                <h3 className="va-section-title">
                  {review.actions.assessIndependently ? "Independent reviewer assessment" : "Sponsor human-criterion assessment"}
                </h3>
                <div className="va-grid-2">
                  <select className="va-select va-mono" value={selectedSubId ?? ""} onChange={e => setSelectedSubId(e.target.value)}>
                    {review.candidates.map(c => (
                      <option key={c.id} value={c.id}>{c.id.slice(0, 10)}</option>
                    ))}
                  </select>
                  <select className="va-select" value={assessCriterion} onChange={e => setAssessCriterion(e.target.value)}>
                    {humanCriteria.map(c => (
                      <option key={c.id} value={c.id}>{c.id}</option>
                    ))}
                  </select>
                </div>
                <select className="va-select" value={assessOutcome} onChange={e => setAssessOutcome(e.target.value as "passed" | "failed")}>
                  <option value="passed">Passed</option>
                  <option value="failed">Failed</option>
                </select>
                <textarea
                  className="va-textarea"
                  rows={2}
                  required
                  placeholder="Provide factual rationale referencing the submitted deliverable…"
                  value={assessReason}
                  onChange={e => setAssessReason(e.target.value)}
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Record assessment</button>
              </form>
            )}

            {review.actions.nominate && (
              <form
                className="va-pane va-pane-pad va-stack-sm"
                onSubmit={e => {
                  e.preventDefault();
                  const winnerId = nominateId || review.candidates.find(c => c.eligibility === "eligible")?.id;
                  if (!winnerId) return;
                  void runAction(
                    () => vectorApi.nominateWinner(taskId, { submissionId: winnerId, reason: nominateReason }).then(() => setNominateReason("")),
                    "Winner nomination recorded.",
                  );
                }}
              >
                <h3 className="va-section-title">Nominate winner</h3>
                <select className="va-select va-mono" value={nominateId} onChange={e => setNominateId(e.target.value)}>
                  <option value="">Select eligible submission…</option>
                  {review.candidates.filter(c => c.eligibility === "eligible").map(c => (
                    <option key={c.id} value={c.id}>{c.id.slice(0, 12)}</option>
                  ))}
                </select>
                <textarea
                  className="va-textarea"
                  rows={2}
                  required
                  placeholder="Explain why this eligible submission is selected…"
                  value={nominateReason}
                  onChange={e => setNominateReason(e.target.value)}
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Submit nomination</button>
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
                    "Challenge filed for independent review.",
                  );
                }}
              >
                <h3 className="va-section-title">File challenge</h3>
                <select className="va-select" value={challengeCriterion} onChange={e => setChallengeCriterion(e.target.value)}>
                  <option value="">Selection outcome challenge</option>
                  {review.criteria.map(c => (
                    <option key={c.id} value={c.id}>Criterion: {c.id} ({c.method})</option>
                  ))}
                </select>
                <textarea
                  className="va-textarea"
                  rows={2}
                  required
                  placeholder="Cite specific evidence or criteria errors supporting this challenge…"
                  value={challengeReason}
                  onChange={e => setChallengeReason(e.target.value)}
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Open challenge</button>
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
                <select id="correction-submission" className="va-select va-mono" value={selectedSubId} onChange={e => setSelectedSubId(e.target.value)}>
                  {review.candidates.map(c => (
                    <option key={c.id} value={c.id}>{c.id.slice(0, 8)} · {c.eligibility}</option>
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
                    "Resolution finalized and frozen.",
                  );
                }}
              >
                <h3 className="va-section-title">Finalize resolution</h3>
                <div className="va-hint">
                  {review.current?.winner
                    ? <>Computed from the committed rule ({review.selection.method}): winner <span className="va-mono">{review.current.winner.slice(0, 8)}</span>. Freezing records this outcome for settlement.</>
                    : review.current?.status === "pending"
                      ? "Verification that could change the outcome was declared unrecoverable. Freezing records an unresolved-verification refund to the sponsor, kept separate from a no-winner refund."
                      : "No eligible submission: the frozen resolution refunds the sponsor."}
                </div>
                {review.lane === "objective" && (
                  <div className="va-hint">
                    Objective lane: the outcome follows mechanically from the evidence. You freeze it as the reviewer holding authority now; afterwards either appointed reviewer may sign it, until the terminal deadline.
                  </div>
                )}
                {review.selection.method === "sponsor-choice" && (!review.nomination || review.nomination.superseded) && (
                  <>
                    <label className="va-label" htmlFor="finalize-selection">Winner (no valid sponsor nomination stands)</label>
                    <select id="finalize-selection" className="va-select va-mono" value={finalizeSelection} onChange={e => setFinalizeSelection(e.target.value)}>
                      <option value="">Use computed outcome</option>
                      {review.candidates.filter(c => c.eligibility === "eligible").map(c => (
                        <option key={c.id} value={c.id}>{c.id.slice(0, 8)}</option>
                      ))}
                    </select>
                  </>
                )}
                <textarea
                  className="va-textarea"
                  rows={2}
                  required={review.lane !== "objective"}
                  aria-label={review.lane === "objective" ? "Note (optional)" : "Resolution rationale"}
                  placeholder={review.lane === "objective" ? "Optional note for the participants (not part of the resolution)…" : "Final adjudication rationale…"}
                  value={finalizeReason}
                  onChange={e => setFinalizeReason(e.target.value)}
                />
                <button type="submit" className="va-btn va-btn-primary" disabled={busy}>Freeze resolution</button>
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
                          <span className="va-mono" style={{ color: "var(--va-ink-muted)" }}>
                            submission {d.submissionId.slice(0, 8)}{d.criterion ? ` · ${d.criterion}` : ""}
                          </span>
                        </div>
                        <StatusIndicator
                          label={d.outcome ? d.outcome : "Open"}
                          tone={d.outcome === "upheld" ? "pass" : d.outcome === "dismissed" ? "neutral" : "warn"}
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

                      {review.actions.counter && !d.counterargument && !d.outcome && (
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

                      {review.actions.rule && !d.outcome && (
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
          {review.audit && review.audit.decisions.length > 0 && (
            <section className="va-pane va-pane-pad va-stack-sm">
              <h2 className="va-section-title">Decision audit trail</h2>
              <div className="va-table-wrap">
                <table className="va-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Action</th>
                      <th>Subject</th>
                      <th>Outcome</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {review.audit.decisions.map((dec, idx) => (
                      <tr key={idx}>
                        <td className="va-num" style={{ whiteSpace: "nowrap", color: "var(--va-ink-muted)" }}>{formatShortTimestamp(dec.at)}</td>
                        <td className="va-mono">{dec.kind}</td>
                        <td className="va-mono">{truncateHash(dec.subject, 10, 4)}</td>
                        <td>{dec.outcome || "—"}</td>
                        <td style={{ color: "var(--va-ink-secondary)" }}>{dec.reason || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}

      {/* ── TAB 3: PURPOSE-BUILT 3-STAGE SETTLEMENT CONSOLE ───────────────── */}
      {tab === "settlement" && (
        <div className="va-stack">
          <div className="va-grid-3">
            {/* Stage 1: Outcome Determination */}
            <section className="va-pane va-pane-pad va-stack-sm">
              <div className="va-kv-label">Stage 1 · Outcome determination</div>
              <h2 className="va-section-title">
                {review.resolution
                  ? review.resolution.winner
                    ? `Winner ${review.resolution.winner.slice(0, 8)}`
                    : review.resolution.status === "unresolved"
                      ? "Verification unresolved (sponsor refund)"
                      : "No eligible winner (refund)"
                  : "Awaiting final resolution"}
              </h2>
              {review.lane === "objective" && <div className="va-hint">Objective lane: either appointed reviewer may authorize this resolution until the terminal deadline.</div>}
              <div className="va-hint">
                Resolution digest: <HashDigest hash={settlement.resolutionHash} leading={10} trailing={6} />
              </div>
              <div className="va-hint">Policy: <span className="va-mono">{settlement.policy}</span></div>
            </section>

            {/* Stage 2: Reviewer EIP-712 Authorization */}
            <section className="va-pane va-pane-pad va-stack-sm">
              <div className="va-kv-label">Stage 2 · Reviewer EIP-712 authorization</div>
              {settlement.authorization ? (
                <>
                  <StatusIndicator label={`Signed by ${settlement.authorization.stage} reviewer`} tone="pass" />
                  <div className="va-hint">Signer: <HashDigest hash={settlement.authorization.signer} leading={8} trailing={6} /></div>
                  <div className="va-hint va-num">Valid until {formatShortTimestamp(settlement.authorization.validUntil)}</div>
                </>
              ) : settlement.authorizations.length > 0 ? (
                <>
                  <StatusIndicator
                    label={`Signed by ${settlement.authorizations[settlement.authorizations.length - 1].stage} reviewer${escrowSettled ? " · executed" : " · expired"}`}
                    tone={escrowSettled ? "pass" : "neutral"}
                  />
                  <div className="va-hint">Signer: <HashDigest hash={settlement.authorizations[settlement.authorizations.length - 1].signer} leading={8} trailing={6} /></div>
                  <div className="va-hint va-num">Recorded {formatShortTimestamp(settlement.authorizations[settlement.authorizations.length - 1].recordedAt)}</div>
                </>
              ) : escrowSettled ? (
                <>
                  <StatusIndicator label="No reviewer authorization" tone="neutral" />
                  <div className="va-hint">The escrow settled without a recorded reviewer signature{settlement.status === "timeout-refunded" ? ": the reward was returned to the sponsor by the timeout refund, which makes no eligibility ruling." : "."}</div>
                </>
              ) : (
                <>
                  <StatusIndicator label="Awaiting reviewer signature" tone="warn" />
                  <div className="va-hint">The active reviewer signs an EIP-712 settlement digest matching the frozen resolution hash.</div>
                </>
              )}
              {review.actions.sign && (
                <div style={{ marginTop: 6 }}>
                  <button
                    type="button"
                    className="va-btn va-btn-primary va-btn-sm"
                    disabled={busy}
                    onClick={() => void runAction(() => vectorApi.signSettlementAuthorization(taskId), "Settlement authorization signed and recorded.")}
                  >
                    Sign EIP-712 authorization
                  </button>
                </div>
              )}
            </section>

            {/* Stage 3: On-Chain Execution & Reconciliation */}
            <section className="va-pane va-pane-pad va-stack-sm">
              <div className="va-kv-label">Stage 3 · On-chain settlement</div>
              <StatusIndicator
                label={settlement.status}
                tone={
                  settlement.status === "paid"
                    ? "pass"
                    : settlement.status === "unrecognized-chain-record"
                      ? "fail"
                      : settlement.status === "refunded" || settlement.status === "unresolved-refunded" || settlement.status === "timeout-refunded"
                        ? "neutral"
                        : "warn"
                }
              />
              <div className="va-hint">
                {formatChainLabel(settlement.chainId)} · {settlement.confirmations} required confirmation{settlement.confirmations === 1 ? "" : "s"}
              </div>
              <div className="va-actions-row" style={{ marginTop: 6 }}>
                {settlement.authorization && !["paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(settlement.status) && (
                  <button
                    type="button"
                    className="va-btn va-btn-primary va-btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void runAction(
                        () => vectorApi.executeSettlement(taskId, settlement.chainId).then(() => undefined),
                        "Settlement transaction executed and reconciled.",
                      )
                    }
                  >
                    Execute settlement
                  </button>
                )}
                <button
                  type="button"
                  className="va-btn va-btn-sm"
                  disabled={busy}
                  onClick={() => void runAction(() => vectorApi.reconcileSettlement(taskId).then(() => undefined), "Chain state reconciled.")}
                >
                  Reconcile chain
                </button>
              </div>
            </section>
          </div>

          {/* Timeout fallback refund (reviewer timeout, or authorization timeout on policy set @3) */}
          <section className="va-pane-soft va-pane-pad va-stack-sm">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
              <div>
                <h3 className="va-section-title">Timeout fallback refund</h3>
                <div className="va-hint">
                  Policy <span className="va-mono">{settlement.fallback.policy}</span> ·{" "}
                  {escrowSettled ? (
                    settlement.status === "timeout-refunded" ? "Executed: the reward was returned to the sponsor." : "Not applicable: the escrow has already settled."
                  ) : (
                    <>
                      Eligible <span className="va-num">{formatShortTimestamp(settlement.fallback.availableAt)}</span> ({formatRelativeTime(settlement.fallback.availableAt)})
                    </>
                  )}
                </div>
              </div>
              {!escrowSettled && (
              <button
                type="button"
                className="va-btn"
                disabled={busy || !settlement.fallback.available}
                onClick={() =>
                  void runAction(
                    () => vectorApi.executeTimeoutFallback(taskId, settlement.chainId).then(() => undefined),
                    "Timeout fallback refund executed.",
                  )
                }
              >
                {settlement.fallback.available ? "Execute timeout refund" : "Not yet eligible"}
              </button>
              )}
            </div>
            {!escrowSettled && review.policies?.fallback.limitations && review.policies.fallback.limitations.length > 0 && (
              <div className="va-hint">{review.policies.fallback.limitations.join(" ")}</div>
            )}
          </section>

          {/* On-chain event log */}
          <section className="va-pane va-pane-pad va-stack-sm">
            <h3 className="va-section-title">Observed on-chain events</h3>
            {settlement.events.length === 0 ? (
              <div className="va-hint">No confirmed escrow events recorded for this agreement yet.</div>
            ) : (
              <div className="va-table-wrap">
                <table className="va-table">
                  <thead>
                    <tr>
                      <th>Event</th>
                      <th>Transaction hash</th>
                      <th>Block</th>
                      <th>Observed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {settlement.events.map((ev, idx) => (
                      <tr key={`${ev.txHash}-${idx}`}>
                        <td style={{ fontWeight: 500 }}>{ev.event}</td>
                        <td><HashDigest hash={ev.txHash} leading={12} trailing={8} /></td>
                        <td className="va-num">{ev.blockNumber}</td>
                        <td className="va-num" style={{ color: "var(--va-ink-muted)" }}>{formatShortTimestamp(ev.observedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
