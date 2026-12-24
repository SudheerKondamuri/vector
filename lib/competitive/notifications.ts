/**
 * Workflow notifications for actionable changes. Each (recipient, task, kind, subject) is stored once, so
 * repeated sweeps and retried transactions cannot create duplicates. Notifications are advisory: they never
 * authorize anything, and every action re-checks permissions and the authoritative chain clock.
 */
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { transaction } from "./service.ts";

export const NOTIFICATION_KINDS = {
  "proposal-received": "Somebody proposed to do this task. Choose who does it.",
  "proposal-accepted": "The sponsor chose you for this task. Your time to work on it has started.",
  "proposal-declined": "The sponsor declined your proposal.",
  "changes-requested": "The sponsor asked for changes. You can submit again until the deadline.",
  "verification-complete": "Verification finished and evidence is available.",
  "verification-unresolved": "Automatic verification retries are exhausted because of infrastructure errors. An authorized party can request a retry.",
  "verification-escalated": "Verification stayed unresolved after every permitted retry. The task's selection remains pending.",
  "verification-retry-requested": "A verification retry was requested.",
  "sponsor-review-open": "The sponsor review window is open.",
  "sponsor-review-overdue": "The sponsor review window ended with criteria still unassessed. They are escalated to the independent reviewer.",
  "challenge-window-open": "The challenge window is open.",
  "dispute-opened": "A participant opened a challenge.",
  "dispute-countered": "The sponsor responded to a challenge.",
  "dispute-ruled": "The independent reviewer ruled on a challenge.",
  "review-window-open": "The primary independent review window is open.",
  "review-escalated-backup": "The primary reviewer did not finalize in time. The backup reviewer's window is open.",
  "resolution-overdue": "Both reviewer windows ended without an executed settlement. Under the committed timeout policy anyone can now return the reward to the sponsor.",
  "verification-corrected": "An independent reviewer corrected automated verification evidence (re-execution or unrecoverable).",
  "settlement-authorized": "The active reviewer signed the settlement. Any party can now execute it before the reviewer's window ends.",
  "resolution-finalized": "The final resolution was recorded.",
  "settlement-recorded": "A settlement transaction was observed on chain.",
} as const;
export type NotificationKind = keyof typeof NOTIFICATION_KINDS;

export async function notify(client: PoolClient, event: { taskId: string; kind: NotificationKind; subject: string; recipients: (string | null | undefined)[]; detail?: Record<string, unknown> }) {
  const recipients = [...new Set(event.recipients.filter((item): item is string => Boolean(item)))];
  if (!recipients.length) return;
  await client.query(`INSERT INTO vector_competitive_notifications (recipient_id, task_id, kind, subject, detail)
    SELECT recipient, $2, $3, $4, $5 FROM unnest($1::text[]) AS recipient ON CONFLICT DO NOTHING`,
  [recipients, event.taskId, event.kind, event.subject.slice(0, 200), JSON.stringify(event.detail ?? {})]);
}

export function listNotifications(token: string, unreadOnly = false) {
  return transaction(token, async (client, actor) => {
    const { rows } = await client.query(`SELECT n.id::text, n.task_id AS "taskId", t.draft->>'title' AS "taskTitle", n.kind, n.detail,
      n.created_at AS "createdAt", n.read_at AS "readAt" FROM vector_competitive_notifications n JOIN vector_competitive_tasks t ON t.id = n.task_id
      WHERE n.recipient_id = $1 AND ($2::boolean IS FALSE OR n.read_at IS NULL) ORDER BY n.created_at DESC, n.id DESC LIMIT 100`, [actor.id, unreadOnly]);
    return { notifications: rows.map(row => ({ ...row, message: NOTIFICATION_KINDS[row.kind as NotificationKind] ?? row.kind })) };
  }, "submissions:read");
}

export function markNotificationsRead(token: string, value: Record<string, unknown>) {
  const ids = value.ids;
  if (!Array.isArray(ids) || !ids.length || ids.length > 100 || ids.some(id => typeof id !== "string" || !(/^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= BigInt("9223372036854775807")))) {
    throw new PilotError(400, "Provide 1 to 100 notification IDs.");
  }
  return transaction(token, async (client, actor) => {
    const { rowCount } = await client.query(`UPDATE vector_competitive_notifications SET read_at = clock_timestamp()
      WHERE recipient_id = $1 AND id = ANY($2::bigint[]) AND read_at IS NULL`, [actor.id, ids]);
    return { marked: rowCount ?? 0 };
  }, "submissions:read");
}
