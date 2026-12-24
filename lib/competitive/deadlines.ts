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
import { announcedAt } from "./status.ts";
import { authorityOf, stageAt } from "./lifecycle.ts";
import { committedDraft } from "./funding.ts";

type Row = { id: string; ownerId: string; draft: AgreementDraft; now: string; operators: string[]; pendingSponsor: number; disputes: number };

/** `atSeconds` overrides the database clock, `batch` how many tasks one transaction handles (tests only). */
export async function sweepDeadlines(database = process.env.DATABASE_URL, atSeconds?: number, batch = 500) {
  if (!database) return 0;
  const client = await poolFor(database).connect();
  let emitted = 0;
  try {
    // Every open task gets its turn, however many there are, and no transaction covers them all.
    for (let after: string | null = null, more = true; more;) {
      await client.query("BEGIN");
      const rows: Row[] = await openTasks(client, after, batch, atSeconds);
      for (const row of rows) emitted += await sweepTask(client, row);
      await client.query("COMMIT");
      after = rows.at(-1)?.id ?? null;
      more = rows.length === batch;
    }
    await client.query("BEGIN");
    emitted += await sweepAnnounced(client, atSeconds);
    emitted += await sweepReservations(client, atSeconds);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
  return emitted;
}

/** The next funded tasks without an outcome, by ID. */
async function openTasks(client: PoolClient, after: string | null, batch: number, atSeconds?: number) {
  const { rows } = await client.query<Row>(`SELECT t.id, t.owner_id AS "ownerId", ${committedDraft()} AS draft, coalesce($1::bigint, extract(epoch FROM clock_timestamp())::bigint)::text AS now,
      coalesce((SELECT array_agg(s.operator_id) FROM vector_competitive_entries s WHERE s.task_id = t.id), '{}') AS operators,
      (SELECT count(*)::int FROM vector_competitive_entries s CROSS JOIN LATERAL jsonb_array_elements(t.draft->'criteria') c
        WHERE s.task_id = t.id AND c->>'method' = 'sponsor-review@1'
        AND NOT EXISTS (SELECT FROM vector_competitive_assessments a WHERE a.submission_id = s.id AND a.criterion = c->>'id')) AS "pendingSponsor",
      (SELECT count(*)::int FROM vector_competitive_disputes d WHERE d.task_id = t.id) AS disputes
    FROM vector_competitive_tasks t JOIN vector_competitive_funding f ON f.task_id = t.id
    WHERE t.state = 'committed' AND NOT EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = t.id)
      AND (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) = 1
      AND ($2::uuid IS NULL OR t.id > $2) ORDER BY t.id LIMIT $3`, [atSeconds ?? null, after, batch]);
  return rows;
}

/** Tells everybody involved when an announced outcome (escrow generation 4) can be executed. Anybody can then send it. */
async function sweepAnnounced(client: PoolClient, atSeconds?: number) {
  const { rows } = await client.query<{ id: string; readyAt: string; recipients: string[] }>(`SELECT * FROM (SELECT t.id, ${announcedAt("t")} AS "readyAt",
      array_remove(array_cat(ARRAY[t.owner_id, t.draft->>'primaryReviewerId', t.draft->>'backupReviewerId'],
        (SELECT array_agg(DISTINCT s.operator_id) FROM vector_competitive_submissions s WHERE s.task_id = t.id)), NULL) AS recipients
      FROM vector_competitive_tasks t WHERE (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) = 1) announced
    WHERE "readyAt"::bigint <= coalesce($1::bigint, extract(epoch FROM clock_timestamp())::bigint)
      AND NOT EXISTS (SELECT FROM vector_competitive_notifications n WHERE n.task_id = announced.id AND n.kind = 'outcome-executable' AND n.subject = "readyAt") LIMIT 500`, [atSeconds ?? null]);
  for (const row of rows) await notify(client, { taskId: row.id, kind: "outcome-executable", subject: row.readyAt, recipients: row.recipients });
  return rows.length;
}

/** Warns a participant once in the last quarter of a held place, at most a day before it ends. Extending it starts this anew. */
async function sweepReservations(client: PoolClient, atSeconds?: number) {
  const { rows } = await client.query<{ taskId: string; operatorId: string; expiresAt: Date }>(`SELECT r.task_id AS "taskId", r.operator_id AS "operatorId", r.expires_at AS "expiresAt"
      FROM vector_competitive_reservations r CROSS JOIN (SELECT coalesce(to_timestamp($1::bigint), clock_timestamp()) AS now) clock
    WHERE r.state = 'active' AND r.expires_at > clock.now AND r.expires_at - clock.now <= least(interval '1 day', (r.expires_at - r.created_at) / 4)
      AND NOT EXISTS (SELECT FROM vector_competitive_notifications n WHERE n.recipient_id = r.operator_id AND n.task_id = r.task_id AND n.kind = 'reservation-ending'
        AND (n.detail->>'expiresAt')::timestamptz = date_trunc('milliseconds', r.expires_at)) ORDER BY r.expires_at LIMIT 500`, [atSeconds ?? null]);
  for (const { taskId, operatorId, expiresAt } of rows) {
    await notify(client, { taskId, kind: "reservation-ending", subject: expiresAt.toISOString(), recipients: [operatorId], detail: { expiresAt: expiresAt.toISOString() } });
  }
  return rows.length;
}

async function sweepTask(client: PoolClient, task: Row) {
  const stage = stageAt(task.draft, BigInt(task.now));
  const { primaryReviewerId: primary, backupReviewerId: backup } = task.draft;
  const events: Parameters<typeof notify>[1][] = [];
  const base = { taskId: task.id, subject: stage };
  if (stage !== "submission" && task.operators.length) {
    events.push({ ...base, kind: "sponsor-review-open", subject: "sponsor-review", recipients: [task.ownerId], detail: { submissions: task.operators.length } });
  }
  const reviewing = authorityOf(stage) !== null || stage === "unresolved";
  if (stage === "challenge" || reviewing) {
    if (task.pendingSponsor > 0) events.push({ ...base, kind: "sponsor-review-overdue", subject: "sponsor-review", recipients: [task.ownerId, primary], detail: { pendingAssessments: task.pendingSponsor } });
    events.push({ ...base, kind: "challenge-window-open", subject: "challenge", recipients: task.operators });
  }
  if (reviewing) events.push({ ...base, kind: "review-window-open", subject: "primary", recipients: [primary], detail: { disputes: task.disputes } });
  if (reviewing && stage !== "primary") events.push({ ...base, kind: "review-escalated-backup", subject: "backup", recipients: [backup, task.ownerId] });
  // Recovery period (escrow generation 3): both reviewers and the sponsor learn that the authorization period ended unsettled.
  if (stage === "recovery-primary" || stage === "recovery-backup" || (stage === "unresolved" && task.draft.recoveryHours)) {
    events.push({ ...base, kind: "review-window-open", subject: "recovery-primary", recipients: [primary, backup, task.ownerId], detail: { recovery: true } });
  }
  if (stage === "recovery-backup" || (stage === "unresolved" && task.draft.recoveryHours)) {
    events.push({ ...base, kind: "review-escalated-backup", subject: "recovery-backup", recipients: [backup, task.ownerId], detail: { recovery: true } });
  }
  if (stage === "unresolved") events.push({ ...base, kind: "resolution-overdue", subject: "unresolved", recipients: [task.ownerId, primary, backup, ...task.operators] });
  for (const event of events) await notify(client, event);
  return events.length;
}
