import { randomUUID } from "node:crypto";
import { getPilotStore } from "../pilot-server/store.ts";
import { getReferenceBundle } from "../pilot-verifier/reference.ts";
import { commitment, sha256 } from "./canonical.ts";
import { event, protocol } from "./service.ts";
import { RUNNER_LIMITS, runVerification, type VectorRunResult } from "./runner.ts";
import { buildEvidenceBundle } from "./evidence.ts";
import { taskTime } from "./model.ts";
import type { VectorTask } from "./types.ts";

const LEASE_MS = 120_000;
const MAX_ATTEMPTS = 2;
const actor = { id: "verification-worker", name: "Verification worker" };
function interrupted(task: VectorTask, patch: string, preflight = false): VectorRunResult {
  const manifest = structuredClone(task.manifest);
  if (preflight) manifest.acceptance.minImprovementPct = 0;
  return { schemaVersion: 1, manifestHash: commitment(manifest), artifactHash: `sha256:${sha256(patch)}`, inputHash: `sha256:${task.manifest.inputs.sourceSha256}`, outcome: "inconclusive", reason: "Worker lease expired before a completed result was persisted.", checks: [], metrics: [], logs: ["Worker interrupted; no successful execution is claimed."], environment: { ...task.manifest.environment, imageDigest: task.manifest.adapter.imageDigest }, runner: { mode: task.manifest.adapter.imageDigest === "development-reference" ? "development-reference" : "container", identity: "vector-solidity-reference-v1", isolation: "Interrupted execution" }, resources: { elapsedMs: LEASE_MS, outputBytes: 0, limits: RUNNER_LIMITS }, generatedAt: new Date().toISOString() };
}
function evidenceAvailability(task: VectorTask): string {
  return taskTime(task) < Date.parse(task.manifest.deadlines.submission)
    ? "Evidence is ready; the agent must still confirm its on-chain commitment before the submission cutoff."
    : "Evidence is retained, but the submission cutoff has passed and no new on-chain commitment is possible.";
}
function finish(task: VectorTask) {
  const submission = task.submission!;
  const bundle = buildEvidenceBundle({ manifest: task.manifest, patch: submission.patch, evidence: submission.runs.at(-1)!, reviewHistory: submission.runs.slice(0, -1).map(run => ({ type: "verification-attempt", result: run })) });
  submission.bundle = bundle; submission.evidenceRoot = bundle.root; submission.job.status = "complete";
  delete submission.job.lockedAt; delete submission.job.workerId;
}
/** Claims under the same serializable store transaction used for all application writes. */
export async function claimVectorJob(workerId: string) {
  return getPilotStore().mutate(state => {
    const now = Date.now();
    for (const task of protocol(state).tasks) {
      const deadlineNow = taskTime(task, now);
      const pre = task.preflight;
      if (pre.status === "running" && now - Date.parse(pre.lockedAt!) > LEASE_MS) {
        pre.runs ??= []; pre.runs.push(interrupted(task, getReferenceBundle().patch, true));
        pre.status = pre.attempts >= MAX_ATTEMPTS ? "inconclusive" : "queued"; pre.reason = "Worker interrupted; bounded retry policy applies.";
        delete pre.lockedAt; delete pre.workerId;
        event(state, task, actor, "preflight.interrupted", `Baseline preflight attempt ${pre.attempts} lost its worker lease.${pre.status === "queued" ? " One infrastructure retry remains." : " The bounded attempts are exhausted; funding remains unavailable."}`);
      }
      const sub = task.submission;
      if (sub?.job.status === "running" && now - Date.parse(sub.job.lockedAt!) > LEASE_MS) {
        sub.runs.push(interrupted(task, sub.patch));
        if (sub.job.attempts >= MAX_ATTEMPTS) finish(task);
        else { sub.job.status = "queued"; sub.job.availableAt = new Date(now).toISOString(); delete sub.job.lockedAt; delete sub.job.workerId; }
        event(state, task, actor, "verification.interrupted", `Verification attempt ${sub.job.attempts} lost its worker lease. ${sub.evidenceRoot ? evidenceAvailability(task) : "One infrastructure retry remains."}`);
      }
      if (pre.status === "queued" && deadlineNow >= Date.parse(task.manifest.deadlines.submission)) {
        pre.status = "inconclusive"; pre.reason = "Submission deadline expired before baseline preflight completed."; pre.checkedAt = new Date(now).toISOString();
        event(state, task, actor, "preflight.expired", pre.reason);
      }
      if (sub?.job.status === "queued" && deadlineNow >= Date.parse(task.manifest.deadlines.verification)) {
        const expired = interrupted(task, sub.patch); expired.reason = "Verification deadline expired before execution completed.";
        expired.logs = ["The verification window closed before another execution could begin; no successful execution is claimed."];
        expired.resources.elapsedMs = 0;
        sub.runs.push(expired); finish(task); event(state, task, actor, "verification.expired", expired.reason);
      }
      if (pre.status === "queued") {
        pre.status = "running"; pre.lockedAt = new Date().toISOString(); pre.workerId = workerId; pre.attempts++;
        event(state, task, actor, "preflight.started", `Baseline preflight attempt ${pre.attempts} started.`);
        return { kind: "preflight" as const, task: structuredClone(task), attempt: pre.attempts, workerId };
      }
      if (sub?.job.status === "queued" && Date.parse(sub.job.availableAt) <= now) {
        sub.job.status = "running"; sub.job.lockedAt = new Date().toISOString(); sub.job.workerId = workerId; sub.job.attempts++;
        event(state, task, actor, "verification.started", `Verification attempt ${sub.job.attempts} started under the committed execution limits.`);
        return { kind: "submission" as const, task: structuredClone(task), attempt: sub.job.attempts, workerId };
      }
    }
    return null;
  });
}
export async function processVectorJob(workerId = `worker-${randomUUID()}`): Promise<boolean> {
  const claim = await claimVectorJob(workerId); if (!claim) return false;
  const manifest = structuredClone(claim.task.manifest);
  // Preflight exercises the known reference optimization at a zero threshold. It
  // proves baseline/adapter availability, not acceptance of a task submission.
  if (claim.kind === "preflight") manifest.acceptance.minImprovementPct = 0;
  const patch = claim.kind === "preflight" ? getReferenceBundle().patch : claim.task.submission!.patch;
  const result = await runVerification({ manifest, patch, mode: manifest.adapter.imageDigest === "development-reference" ? "development-reference" : "container", image: manifest.adapter.imageDigest });
  await getPilotStore().mutate(state => {
    const task = protocol(state).tasks.find(t => t.id === claim.task.id); if (!task) return;
    if (claim.kind === "preflight") {
      const pre = task.preflight;
      if (pre.status !== "running" || pre.workerId !== workerId || pre.attempts !== claim.attempt) return;
      const expired = taskTime(task) >= Date.parse(task.manifest.deadlines.submission);
      if (expired) { result.outcome = "inconclusive"; result.reason = "Submission deadline expired before baseline preflight completed."; }
      pre.runs ??= []; pre.runs.push(result); pre.reason = result.reason; pre.checkedAt = result.generatedAt;
      pre.status = result.outcome === "passed" ? "passed" : result.outcome === "inconclusive" && !expired && pre.attempts < MAX_ATTEMPTS ? "queued" : "inconclusive";
      delete pre.lockedAt; delete pre.workerId;
      event(state, task, actor, "preflight.completed", `Baseline preflight attempt ${pre.attempts}: ${result.outcome}.${pre.status === "queued" ? " One infrastructure retry remains." : pre.status === "passed" ? " Funding becomes available after both reviewers consent." : " Funding remains unavailable for this task."}`);
    } else {
      const sub = task.submission!;
      if (sub.job.status !== "running" || sub.job.workerId !== workerId || sub.job.attempts !== claim.attempt) return;
      const expired = taskTime(task) >= Date.parse(task.manifest.deadlines.verification);
      if (expired) { result.logs.push(`Run finished after the verification deadline; raw outcome: ${result.outcome}.`); result.outcome = "inconclusive"; result.reason = "Verification deadline expired before the result was persisted."; }
      sub.runs.push(result);
      if (result.outcome === "inconclusive" && sub.job.attempts < MAX_ATTEMPTS && !expired) { sub.job.status = "queued"; sub.job.availableAt = new Date(Date.now() + 1000).toISOString(); delete sub.job.lockedAt; delete sub.job.workerId; }
      else finish(task);
      event(state, task, actor, "verification.completed", `Verification attempt ${sub.job.attempts}: ${result.outcome}. ${sub.evidenceRoot ? evidenceAvailability(task) : "One infrastructure retry remains."}`);
    }
  });
  return true;
}
