/**
 * Verification API: status, attempt history and authorized manual retries.
 *
 * A manual retry is allowed only for an unresolved job (every automatic attempt of the current round ended
 * in an infrastructure error or interruption), before the task's resolution is frozen, and for at most
 * MAX_ROUNDS - 1 extra rounds. The submitting operator (including its scoped credential), the sponsor and
 * an appointed reviewer may request it. A retry re-evaluates the same immutable bytes against the same
 * committed criteria; it cannot change a completed evaluation.
 */
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { MAX_ROUND_ATTEMPTS, MAX_ROUNDS } from "./jobs.ts";
import { marketSnapshot } from "./marketplace.ts";
import { notify } from "./notifications.ts";
import { transaction } from "./service.ts";
import { appointedReviewer, currentSubmission, submissionById } from "./submissions.ts";

type JobRow = { status: "queued" | "running" | "complete" | "unresolved"; attempt: number; round: number; roundAttempts: number; availableAt: Date;
  lastError: string | null; unresolvedAt: Date | null; escalatedAt: Date | null };

const EXPLANATIONS: Record<string, string> = {
  "sandbox-unavailable": "The execution sandbox is not configured or its pinned image is missing on the worker host. An operator must fix the deployment; then request a retry.",
  "sandbox-misconfigured": "The sandbox settings are invalid. An operator must correct VECTOR_VERIFICATION_SANDBOX / VECTOR_SANDBOX_IMAGE; then request a retry.",
  "sandbox-failed": "The container runtime could not start the sandbox. Check the Docker daemon on the worker host; then request a retry.",
  "sandbox-timeout": "The sandbox did not answer within its outer limit (host overload or a stuck runtime). Request a retry once the worker host is healthy.",
  "invalid-sandbox-output": "The sandbox harness returned an unreadable report. Request a retry; if it repeats, inspect the worker logs.",
  "verifier-timeout": "The bounded evaluator process exceeded its time budget. Request a retry once the worker host is healthy.",
  "verifier-crashed": "The bounded evaluator process exited unexpectedly. Request a retry; if it repeats, inspect the worker logs.",
  "invalid-verifier-output": "The evaluator returned an invalid response. Request a retry; if it repeats, inspect the worker logs.",
  "worker-interrupted": "The worker stopped before recording a result (crash, restart or lost database connection). Retries resume automatically while attempts remain.",
  "input-integrity": "A committed task input no longer matches the manifest digest. This needs an operator investigation; retrying will not help until storage is repaired.",
  "context-unavailable": "The worker could not load the committed submission data. Check database health; then request a retry.",
  "legacy-exhausted": "Recorded before attempt diagnostics existed. Request a retry to evaluate again with the current worker.",
  "declared-unrecoverable": "An independent reviewer declared this verification unrecoverable under the committed correction policy. It stays unresolved and cannot be retried.",
};

export function explainError(code: string | null) { return code ? EXPLANATIONS[code] ?? "An infrastructure error prevented evaluation. Request a retry." : null; }

export async function verificationState(client: PoolClient, submissionId: string) {
  const { rows: [job] } = await client.query<JobRow>(`SELECT status, attempt, round, round_attempts AS "roundAttempts", available_at AS "availableAt",
    last_error AS "lastError", unresolved_at AS "unresolvedAt", escalated_at AS "escalatedAt" FROM vector_competitive_jobs WHERE submission_id = $1`, [submissionId]);
  if (!job) return null;
  const { rows: attempts } = await client.query(`SELECT attempt, round, worker_id AS "workerId", started_at AS "startedAt", finished_at AS "finishedAt",
    outcome, error_code AS "errorCode", diagnostic, evidence_digest AS "evidenceHash" FROM vector_competitive_verification_attempts
    WHERE submission_id = $1 ORDER BY attempt`, [submissionId]);
  const { rows: retries } = await client.query(`SELECT round, actor_id AS "actorId", reason, created_at AS "createdAt"
    FROM vector_competitive_retry_requests WHERE submission_id = $1 ORDER BY round`, [submissionId]);
  const { rows: corrections } = await client.query<{ disposition: "re-execute" | "unrecoverable"; evidenceHash: string | null }>(`SELECT id, sequence,
    evidence_digest AS "evidenceHash", disposition, basis, reason, actor_id AS "actorId", dispute_id AS "disputeId", created_at AS "createdAt"
    FROM vector_competitive_corrections WHERE submission_id = $1 ORDER BY sequence`, [submissionId]);
  const invalidated = new Set(corrections.map(item => item.evidenceHash).filter(Boolean));
  const unrecoverable = corrections.some(item => item.disposition === "unrecoverable");
  const recorded = attempts.filter(item => item.outcome !== "interrupted").at(-1)?.evidenceHash ?? null;
  // A receipt invalidated by a reviewer correction is never current; neither is any receipt once verification is unrecoverable.
  const latest = recorded && !invalidated.has(recorded) && !unrecoverable ? recorded : null;
  return {
    status: job.status, escalated: Boolean(job.escalatedAt), attempt: job.attempt, round: job.round, maxRounds: MAX_ROUNDS,
    roundAttempts: job.roundAttempts, maxRoundAttempts: MAX_ROUND_ATTEMPTS, nextAttemptAt: job.status === "queued" ? job.availableAt : null,
    lastError: job.lastError, guidance: explainError(job.lastError), unresolvedAt: job.unresolvedAt, escalatedAt: job.escalatedAt,
    retriesRemaining: job.status === "unresolved" ? MAX_ROUNDS - job.round : null, currentEvidence: latest,
    attempts: attempts.map(item => ({ ...item, current: item.evidenceHash !== null && item.evidenceHash === latest, invalidated: invalidated.has(item.evidenceHash) })), retries,
    corrections, unrecoverable,
  };
}

export async function retryVerification(submissionId: string, token: string, human: boolean, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["reason"]);
  const reason = input.reason;
  if (typeof reason !== "string" || reason.trim().length < 12 || reason.length > 2000 || reason.includes("\0")) {
    throw new PilotError(400, "Explain the retry in 12 to 2,000 characters (for example, the repaired infrastructure).");
  }
  return transaction(token, async (client, actor, accounts) => {
    const submission = await submissionById(client, submissionId);
    const task = await marketSnapshot(client, submission.taskId);
    const operator = submission.operatorId === actor.id;
    const sponsor = human && task.ownerId === actor.id;
    const reviewer = human && !sponsor && !operator && await appointedReviewer(client, task, accounts, actor.id);
    if (!operator && !sponsor && !reviewer) throw new PilotError(404, "Submission not found.");
    await currentSubmission(client, submissionId, submission.taskId);
    const { rows: [job] } = await client.query<{ status: string; round: number }>("SELECT status, round FROM vector_competitive_jobs WHERE submission_id = $1 FOR UPDATE", [submissionId]);
    if (!job || job.status !== "unresolved") throw new PilotError(409, "Only unresolved verification can be retried. Completed results are immutable and pending work is still being retried automatically.");
    const { rowCount: declared } = await client.query("SELECT FROM vector_competitive_corrections WHERE submission_id = $1 AND disposition = 'unrecoverable'", [submissionId]);
    if (declared) throw new PilotError(409, "An independent reviewer declared this verification unrecoverable. It stays unresolved.", undefined, undefined, "verification-unrecoverable");
    if (job.round >= MAX_ROUNDS) throw new PilotError(409, "Every permitted retry round has been used. The verification is escalated and the task's selection stays pending.");
    const { rowCount: frozen } = await client.query("SELECT FROM vector_competitive_resolutions WHERE task_id = $1", [task.id]);
    if (frozen) throw new PilotError(409, "The task's resolution is frozen. Verification can no longer change.");
    const round = job.round + 1;
    await client.query("INSERT INTO vector_competitive_retry_requests (submission_id, round, actor_id, reason) VALUES ($1,$2,$3,$4)", [submissionId, round, actor.id, reason.trim()]);
    await client.query(`UPDATE vector_competitive_jobs SET status = 'queued', round = $2, round_attempts = 0, available_at = clock_timestamp(),
      unresolved_at = NULL, escalated_at = NULL WHERE submission_id = $1`, [submissionId, round]);
    await notify(client, { taskId: task.id, kind: "verification-retry-requested", subject: `${submissionId}:${round}`,
      recipients: [submission.operatorId, task.ownerId].filter(id => id !== actor.id), detail: { submissionId, round, by: actor.id } });
    return { submissionId, round, status: "queued" as const };
  }, "submissions:write");
}
