/**
 * An entry is what one account has in a task: one slot, and one or more numbered submissions. The latest is the entry. It
 * counts from its own time, so a revision never inherits an earlier place. Older ones are kept and can no longer win.
 */
import type { PoolClient } from "pg";
import type { MarketTask } from "./funding.ts";
import { participationLimits } from "./policies.ts";

export interface EntryState {
  submissionId: string;
  bundleHash: string;
  revision: number;
  maxRevisions: number;
  /** Whether a new revision would be accepted now, apart from the deadline. */
  canRevise: boolean;
  reason: "last-revision" | "still-checking" | "already-valid" | "passed-on" | "closed" | null;
  /** With one participant at a time: this entry failed and has let go of the task, so somebody else can take it. */
  lapsed: boolean;
  message: string;
}

export async function entryState(client: PoolClient, task: MarketTask, operatorId: string): Promise<EntryState | null> {
  const { rows: [row] } = await client.query<{ submissionId: string; bundleHash: string; revision: number; status: string; results: { criterion: string; status: string }[] | null; assessed: Record<string, string> | null; lapsed: boolean; passedOn: boolean }>(`
    SELECT s.id AS "submissionId", s.bundle_hash AS "bundleHash", s.revision, j.status,
      (SELECT convert_from(e.content, 'UTF8')::jsonb->'results' FROM vector_competitive_evidence e WHERE e.submission_id = s.id ORDER BY e.attempt DESC LIMIT 1) AS results,
      (SELECT jsonb_object_agg(a.criterion, a.outcome) FROM vector_competitive_assessments a WHERE a.submission_id = s.id) AS assessed,
      NOT vector_competitive_holds_slot(r, t.draft->'participation') AS lapsed, vector_competitive_passed_on(r.id) AS "passedOn"
    FROM vector_competitive_entries s JOIN vector_competitive_jobs j ON j.submission_id = s.id
      JOIN vector_competitive_reservations r ON r.id = s.reservation_id JOIN vector_competitive_tasks t ON t.id = s.task_id WHERE s.task_id = $1 AND s.operator_id = $2`, [task.id, operatorId]);
  if (!row) return null;
  const { status, results, assessed, passedOn, ...entry } = row;
  const { maxRevisions } = participationLimits(task.policies);
  const left = maxRevisions - entry.revision;
  const valid = task.draft.criteria!.every(item => (assessed?.[item.id] ?? results?.find(result => result.criterion === item.id)?.status) === "passed");
  const [reason, message]: [EntryState["reason"], string] = left <= 0
    ? ["last-revision", maxRevisions === 1 ? "You have already submitted to this task." : `You have used all ${maxRevisions} submissions that this task allows.`]
    // One at a time: otherwise a participant could fill the queue, or replace work before anybody knows how it did.
    : status !== "complete" && status !== "unresolved" ? ["still-checking", `Submission ${entry.revision} is still being checked. You can replace it when the result is there.`]
      : valid && task.draft.selection!.method === "first-valid" ? ["already-valid", "Your submission meets every requirement. A new one would give up its place, so none is accepted."]
        : passedOn ? ["passed-on", "The time to replace this submission is over, and somebody else has the task now."]
        : [null, `You can replace submission ${entry.revision} until the deadline, ${left} more ${left === 1 ? "time" : "times"}. The new one counts from the moment you submit it.`];
  return { ...entry, maxRevisions, canRevise: reason === null, reason, message };
}
