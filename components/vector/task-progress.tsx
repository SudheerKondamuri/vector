import Link from "next/link";
import { ArrowRight, Check, Clock3 } from "lucide-react";
import type { VectorTaskDetail } from "@/lib/vector/types";
import { date } from "./ui";
import styles from "./task-progress.module.css";

function guidance(detail: VectorTaskDetail, userId: string) {
  const { task, role, phase } = detail;
  const now = Math.max(Date.now(), task.chain?.timestamp ? Date.parse(task.chain.timestamp) : 0);
  const cutoff = task.manifest.deadlines.submission;
  if (["released", "refunded", "unresolved_timeout"].includes(task.status)) return {
    title: task.status === "released" ? "The reward has been released." : task.status === "refunded" ? "The escrow has been refunded." : "Review ended without a resolved outcome.",
    description: "Inspect the confirmed transactions and retain the evidence and complete task history.",
    tab: "settlement", label: "View settlement",
  };
  if (task.syncError) return { title: "Reconcile the chain before continuing.", description: "The latest chain state is unavailable. Refresh settlement to recover the confirmed status.", tab: "settlement", label: "Open settlement" };
  if (task.transactions.some(tx => tx.status === "pending")) return { title: "A transaction is awaiting confirmation.", description: "Keep its broadcast hash. Further signing waits until the transaction is reconciled.", tab: "settlement", label: "Track confirmation" };
  if (task.status === "draft") {
    if (now >= Date.parse(cutoff)) return { title: "This draft’s submission cutoff has passed.", description: "Its committed deadline cannot move. Create a new task with enough time for work, verification and confirmation.", tab: "overview", label: "Inspect the brief" };
    if (["primary", "backup"].includes(role) && !task.consents.some(consent => consent.userId === userId && consent.manifestHash === task.manifestHash)) return { title: "Review and consent to your assignment.", description: "Inspect the exact criteria, fee, affiliations and deadlines before accepting the reviewer role.", tab: "overview", label: "Review assignment" };
    if (task.preflight.status === "inconclusive") return { title: "The baseline did not establish a usable result.", description: task.preflight.reason || "Inspect the preserved attempts and infrastructure limitations before preparing a new task.", tab: "overview", label: "Inspect baseline issue" };
    if (task.preflight.status !== "passed") return { title: "The baseline is being prepared.", description: task.preflight.reason || "Funding becomes available after the pinned adapter completes its baseline preflight.", tab: "overview", label: "Inspect preflight" };
    if (task.consents.length < 2) return { title: "Waiting for reviewer consent.", description: "Both named reviewers must accept this exact manifest before the sponsor can fund the task.", tab: "overview", label: "See participants" };
    return { title: role === "sponsor" ? "The committed task is ready to fund." : "Waiting for the sponsor to fund the task.", description: "The reward and both reviewer fees are deposited together. Work opens after funding confirms.", tab: "overview", label: role === "sponsor" ? "Fund the task" : "Inspect funding terms" };
  }
  if (!task.chain?.submitted && now >= Date.parse(cutoff)) return { title: "No final submission was confirmed before cutoff.", description: "An uploaded patch alone does not satisfy the on-chain submission requirement. The no-submission refund is now available.", tab: "settlement", label: "Open refund action" };
  if (role === "agent" && task.status === "funded") return { title: "Accept the terms and reserve your task.", description: "Check the reward, allowed changes and sponsor-refund timeout policy before accepting the work.", tab: "overview", label: "Reserve the task" };
  if (role === "agent" && task.status === "reserved" && !task.submission) return { title: "Work externally, then upload your final patch.", description: `Leave enough time for verification and on-chain confirmation before ${date(cutoff)}.`, tab: "overview", label: "Download inputs and submit" };
  if (role === "agent" && task.submission && !task.chain?.submitted) return task.submission.evidenceRoot
    ? { title: "Commit your artifact and evidence root on chain.", description: `The evidence is ready. Confirm the final submission before ${date(cutoff)}.`, tab: "overview", label: "Commit final submission" }
    : { title: "Your uploaded patch is being verified.", description: "Inspect the preserved execution attempts. The final commitment becomes available when the evidence bundle is ready.", tab: "evidence", label: "Follow verification" };
  if (task.status === "funded") return { title: "Waiting for the assigned agent to reserve the task.", description: "The agent must accept the committed scope and review policy before beginning work.", tab: "overview", label: "Inspect the assignment" };
  if (task.status === "reserved" && !task.submission) return { title: "The assigned agent is working.", description: `Its final patch, verification and on-chain commitment must finish before ${date(cutoff)}.`, tab: "overview", label: "Inspect the brief" };
  if (task.status === "reserved" && task.submission && !task.chain?.submitted) return { title: task.submission.evidenceRoot ? "Waiting for the agent’s final commitment." : "The uploaded patch is being verified.", description: "Follow the preserved execution attempts. An uploaded artifact becomes eligible for review after its on-chain commitment confirms.", tab: "evidence", label: "Inspect the evidence" };
  if (role === "primary" && task.chain?.submitted && !task.chain.verification && now < Date.parse(task.manifest.deadlines.verification)) return { title: "Replay the evidence and attest the recorded outcome.", description: "The primary reviewer signs the verification attestation after inspecting the committed artifact and execution.", tab: "review", label: "Open verification review" };
  if (role === "sponsor" && task.chain?.submitted && !task.chain.proposal && now < Date.parse(task.manifest.deadlines.proposal)) return { title: task.chain.verification === 1 || task.chain.verification === 2 ? "Record the sponsor’s proposal." : "Waiting for a conclusive attestation.", description: "Acceptance or criterion-linked rejection is recorded before the proposal deadline; it does not immediately move funds.", tab: "review", label: "Inspect proposal" };
  const needsReview = task.chain?.submitted && (task.chain.challenged || [0, 3].includes(task.chain.verification) || task.chain.proposal === 0);
  if (needsReview && ((role === "primary" && phase === "primary" && !task.chain?.primaryReviewed) || (role === "backup" && phase === "backup" && !task.chain?.backupReviewed))) return { title: "Your review authority is active.", description: "Resolve the case under the funded criteria, or record it unresolved if the evidence cannot establish an outcome.", tab: "review", label: "Record review decision" };
  if (phase === "timeout") return { title: "The final review deadline has passed.", description: "Any participant can finalize the unresolved timeout refund of the remaining reward and unused fees.", tab: "settlement", label: "Finalize timeout" };
  if (task.chain?.submitted && task.chain.proposal > 0 && [1, 2].includes(task.chain.verification) && !task.chain.challenged && ["primary", "backup"].includes(phase)) return { title: "The unchallenged proposal can now settle.", description: "Finalize it before the last review deadline. Payment is recorded only after chain confirmation.", tab: "settlement", label: "Finalize proposal" };
  return { title: phase === "challenge" ? "The challenge window is open." : "Follow the committed review schedule.", description: "Inspect the evidence, proposals and active reviewer. The funded deadlines remain fixed for every participant.", tab: "review", label: "View review status" };
}

export function TaskProgress({ detail, userId }: { detail: VectorTaskDetail; userId: string }) {
  const { task, phase } = detail;
  const next = guidance(detail, userId);
  const settled = ["released", "refunded", "unresolved_timeout"].includes(task.status);
  const steps = [
    { label: "Brief", done: true },
    { label: "Funded", done: !!task.chain },
    { label: "Reserved", done: !!task.chain?.reserved || !!task.chain?.submitted },
    { label: "Evidence", done: !!task.submission?.evidenceRoot },
    { label: "Committed", done: !!task.chain?.submitted },
    { label: "Settled", done: settled },
  ];
  const firstPending = steps.findIndex(step => !step.done);
  return <section className={styles.progress} aria-label="Task progress and next action">
    <ol className={styles.journey}>
      {steps.map((step, index) => <li key={step.label} className={step.done ? styles.done : !settled && index === firstPending ? styles.current : undefined}>
        <span className={styles.marker}>{step.done ? <Check size={12} aria-hidden="true" /> : String(index + 1).padStart(2, "0")}</span>
        <span>{step.label}<span className="vx-sr-only">: {step.done ? "recorded" : "not recorded"}</span></span>
      </li>)}
    </ol>
    <div className={styles.next}>
      <div><span className="vx-eyebrow">{settled ? "TASK OUTCOME" : "YOUR NEXT STEP"}</span><h2>{next.title}</h2><p>{next.description}</p></div>
      <Link href={`/workspace?task=${task.id}&tab=${next.tab}`} className="vx-button vx-button-quiet">{next.label}<ArrowRight size={15} aria-hidden="true" /></Link>
    </div>
    {!settled && <div className={styles.phase}><Clock3 size={13} aria-hidden="true" />Current policy stage: <strong>{phase}</strong><span>Exact UTC deadlines appear in the brief.</span></div>}
  </section>;
}
