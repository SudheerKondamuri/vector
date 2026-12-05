/**
 * Deadline sweep run by the worker. It detects committed stage boundaries of funded, unresolved tasks and
 * emits notifications: sponsor review opening and nonresponse escalation to the independent reviewer, the
 * challenge window, the primary review window, escalation to the backup reviewer and an overdue resolution.
 *
 * The sweep is advisory and uses the database clock. Authorization of every action still uses the
 * confirmed chain timestamp (see reviewClock in review.ts), so a skewed sweep can delay a reminder but can
 * never open or close a window.
 */
import type { PoolClient } from "pg";
import { poolFor } from "../platform/database.ts";
import type { AgreementDraft } from "./types.ts";
import { notify } from "./notifications.ts";
import { stageAt } from "./lifecycle.ts";

type Row = { id: string; ownerId: string; draft: AgreementDraft; now: string; operators: string[]; pendingSponsor: number; disputes: number };

/** `atSeconds` overrides the database clock (tests only). */
export async function sweepDeadlines(database = process.env.DATABASE_URL, atSeconds?: number) {
  if (!database) return 0;
  const client = await poolFor(database).connect();
  let emitted = 0;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<Row>(`SELECT t.id, t.owner_id AS "ownerId", t.draft, coalesce($1::bigint, extract(epoch FROM clock_timestamp())::bigint)::text AS now,
        coalesce((SELECT array_agg(s.operator_id) FROM vector_competitive_submissions s WHERE s.task_id = t.id), '{}') AS operators,
        (SELECT count(*)::int FROM vector_competitive_submissions s CROSS JOIN LATERAL jsonb_array_elements(t.draft->'criteria') c
          WHERE s.task_id = t.id AND c->>'method' = 'sponsor-review@1'
          AND NOT EXISTS (SELECT FROM vector_competitive_assessments a WHERE a.submission_id = s.id AND a.criterion = c->>'id')) AS "pendingSponsor",
        (SELECT count(*)::int FROM vector_competitive_disputes d WHERE d.task_id = t.id) AS disputes
      FROM vector_competitive_tasks t JOIN vector_competitive_funding f ON f.task_id = t.id
      WHERE t.state = 'committed' AND NOT EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = t.id)
        AND (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) = 1
      ORDER BY t.id LIMIT 500`, [atSeconds ?? null]);
    for (const row of rows) emitted += await sweepTask(client, row);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
  return emitted;
}

async function sweepTask(client: PoolClient, task: Row) {
  const stage = stageAt(task.draft, BigInt(task.now));
  const { primaryReviewerId: primary, backupReviewerId: backup } = task.draft;
  const events: Parameters<typeof notify>[1][] = [];
  const base = { taskId: task.id, subject: stage };
  if (stage !== "submission" && task.operators.length) {
    events.push({ ...base, kind: "sponsor-review-open", subject: "sponsor-review", recipients: [task.ownerId], detail: { submissions: task.operators.length } });
  }
  if (["challenge", "primary", "backup", "unresolved"].includes(stage)) {
    if (task.pendingSponsor > 0) events.push({ ...base, kind: "sponsor-review-overdue", subject: "sponsor-review", recipients: [task.ownerId, primary], detail: { pendingAssessments: task.pendingSponsor } });
    events.push({ ...base, kind: "challenge-window-open", subject: "challenge", recipients: task.operators });
  }
  if (["primary", "backup", "unresolved"].includes(stage)) events.push({ ...base, kind: "review-window-open", subject: "primary", recipients: [primary], detail: { disputes: task.disputes } });
  if (["backup", "unresolved"].includes(stage)) events.push({ ...base, kind: "review-escalated-backup", subject: "backup", recipients: [backup, task.ownerId] });
  if (stage === "unresolved") events.push({ ...base, kind: "resolution-overdue", subject: "unresolved", recipients: [task.ownerId, primary, backup, ...task.operators] });
  for (const event of events) await notify(client, event);
  return events.length;
}
