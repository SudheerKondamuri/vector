/**
 * Workflow notifications for actionable changes. Each (recipient, task, kind, subject) is stored once, so
 * repeated sweeps and retried transactions cannot create duplicates. Notifications are advisory: they never
 * authorize anything, and every action re-checks permissions and the authoritative chain clock.
 */
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { transaction } from "./service.ts";

export const NOTIFICATION_KINDS = {
  "appointed": "A sponsor asks you to review this task. Read the agreement, then accept or decline.",
  "appointment-accepted": "A reviewer accepted your agreement.",
  "appointment-declined": "A reviewer declined. This task cannot open with them, so choose somebody else.",
  "proposal-received": "Somebody proposed to do this task. Choose who does it.",
  "proposal-accepted": "The sponsor chose you for this task. Your time to work on it has started.",
  "proposal-declined": "The sponsor declined your proposal.",
  "reservation-ending": "The time that your place is held for you is almost over. Submit, or extend it if the agreement allows that.",
  "changes-requested": "The sponsor asked for changes. You can submit again until the deadline.",
  "verification-complete": "Verification finished and evidence is available.",
  "verification-unresolved": "Automatic verification retries are exhausted because of infrastructure errors. An authorized party can request a retry.",
  "verification-escalated": "Verification stayed unresolved after every permitted retry. The task's selection remains pending.",
  "verification-retry-requested": "A verification retry was requested.",
  "sponsor-review-open": "The sponsor review window is open.",
  "sponsor-review-overdue": "The sponsor's review time ended with decisions left open. The agreement says whether the work now counts as accepted or a reviewer decides.",
  "challenge-window-open": "The challenge window is open.",
  "dispute-opened": "A participant opened a challenge.",
  "dispute-countered": "The sponsor responded to a challenge.",
  "dispute-ruled": "A reviewer ruled on a challenge.",
  "review-window-open": "The primary independent review window is open.",
  "review-escalated-backup": "The primary reviewer did not finalize in time. The backup reviewer's window is open.",
  "resolution-overdue": "The time to settle ended without a settlement. Anyone can now return the reward to the sponsor, as the agreement says.",
  "verification-corrected": "The check results of a submission were set aside. The checks run again, or the result counts as unresolved.",
  "settlement-authorized": "A reviewer signed the settlement. Anyone involved can now execute it, before the reviewer's turn ends.",
  "resolution-finalized": "The outcome is final.",
  "outcome-signed": "The outcome is signed. Anyone involved can now announce it on chain. 48 hours later it can be executed.",
  "outcome-announced": "The outcome was announced on chain. It can be executed after a wait of 48 hours, unless a reviewer settles first.",
  "outcome-executable": "The announced outcome can be executed now. Anyone can send the transaction.",
  "release-requested": "The sponsor accepted the work and signed to pay it at once. The attestor's signature is next.",
  "release-ready": "The attestor agreed to pay the accepted work at once. Anyone involved can send the payment.",
  "announcement-disputed": "The attestor withdraws from this agreement, because of an announced outcome that it does not confirm. Its transaction cancels the announcement. Send it now.",
  "attestor-withdrawn": "The attestor withdrew from this agreement, and an announcement that was waiting is cancelled.",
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
