/**
 * Independent reviewers answer for each committed agreement that names them. Accepting is final, because the deposit then fixes
 * their wallets in the escrow. Declining is not: a reviewer who changes their mind can accept for as long as the task can open.
 */
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import type { MarketTask } from "./funding.ts";
import { hasReviewerGrant, type Directory } from "./identity.ts";
import { marketSnapshot, marketTask } from "./marketplace.ts";
import { notify } from "./notifications.ts";
import { transaction } from "./service.ts";
import { lifecycleColumns, lifecycleOf, type LifecycleRow } from "./status.ts";
import type { AgreementDraft } from "./types.ts";
import { linkedWallet, noWallet, requireWallet } from "./wallet.ts";

export interface Answer { state: "pending" | "accepted" | "declined"; at: string | null; reason: string | null }

/** What the reviewers of a committed agreement answered, or null if it names none. */
export async function reviewerAnswers(client: PoolClient, taskId: string, draft: AgreementDraft): Promise<{ primary: Answer; backup: Answer } | null> {
  if (!draft.primaryReviewerId || !draft.backupReviewerId) return null;
  // Later rows count more: an acceptance replaces a refusal.
  const { rows } = await client.query<{ id: string; state: "accepted" | "declined"; at: Date; reason: string | null }>(`SELECT user_id AS id, 'declined' AS state, declined_at AS at, reason, 1 AS rank FROM vector_appointment_refusals WHERE task_id = $1
    UNION ALL SELECT user_id, 'accepted', accepted_at, NULL, 2 FROM vector_competitive_appointments WHERE task_id = $1 ORDER BY rank`, [taskId]);
  const answer = (id: string): Answer => {
    const row = rows.findLast(item => item.id === id);
    return row ? { state: row.state, at: row.at.toISOString(), reason: row.reason } : { state: "pending", at: null, reason: null };
  };
  return { primary: answer(draft.primaryReviewerId), backup: answer(draft.backupReviewerId) };
}

export function reviewerAppointments(token: string) {
  return transaction(token, async (client, actor, accounts) => {
    if (!hasReviewerGrant(accounts, actor.id)) return { appointments: [] };
    const { rows } = await client.query<LifecycleRow & { id: string; title: string; manifestHash: string; accepted: boolean; declined: boolean }>(`SELECT t.id, t.state, t.draft,
      t.draft->>'title' AS title, m.digest AS "manifestHash", ${lifecycleColumns}, a.user_id IS NOT NULL AS accepted, a.user_id IS NULL AND d.user_id IS NOT NULL AS declined
      FROM vector_competitive_tasks t JOIN vector_competitive_manifests m ON m.task_id = t.id
      LEFT JOIN vector_competitive_appointments a ON a.task_id = t.id AND a.user_id = $1 LEFT JOIN vector_appointment_refusals d ON d.task_id = t.id AND d.user_id = $1
      WHERE t.state = 'committed' AND (t.draft->>'primaryReviewerId' = $1 OR t.draft->>'backupReviewerId' = $1)
      ORDER BY t.created_at DESC`, [actor.id]);
    return { appointments: rows.map(({ draft, escrowStatus, fundingPlanned, resolutionDecision, serverNow, state, recoveryHours, readyAt, observedChainNow, ...row }) => ({ ...row,
      role: draft.primaryReviewerId === actor.id ? "primary" : "backup",
      lifecycle: lifecycleOf({ draft, escrowStatus, fundingPlanned, resolutionDecision, serverNow, state, recoveryHours, readyAt, observedChainNow }) })) };
  });
}

/** Who asks, what was answered, and whether accepting is possible. The task itself is what `discoverTask` gives to its insiders. */
async function view(client: PoolClient, task: MarketTask, actorId: string) {
  const role = task.draft.primaryReviewerId === actorId ? "primary" as const : "backup" as const;
  const answers = (await reviewerAnswers(client, task.id, task.draft))!;
  const { rows: [record] } = await client.query<{ content: Buffer; sponsorName: string }>(`SELECT m.content, a.name AS "sponsorName" FROM vector_competitive_manifests m
    JOIN vector_competitive_tasks t ON t.id = m.task_id JOIN vector_accounts a ON a.id = t.owner_id WHERE m.task_id = $1`, [task.id]);
  const wallet = await linkedWallet(client, actorId);
  const { state } = answers[role];
  const obstacle = state === "accepted" ? "You have accepted." : expired(task) ? "The time to submit has ended, so this task cannot open any more." : wallet ? null : (await noWallet(client, actorId)).message;
  return {
    role, answer: answers[role], sponsorName: record.sponsorName, wallet, accept: { allowed: obstacle === null, message: obstacle },
    manifest: JSON.parse(record.content.toString("utf8")) as Record<string, unknown>, manifestHash: task.digest,
  };
}

const expired = (task: MarketTask) => Date.now() >= Date.parse(task.draft.submissionDeadline!);

function requireAppointed(task: MarketTask, accounts: Directory, actorId: string) {
  if (!hasReviewerGrant(accounts, actorId) || ![task.draft.primaryReviewerId, task.draft.backupReviewerId].includes(actorId)) throw new PilotError(404, "Competitive task not found.");
}

export function readAppointment(id: string, token: string) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketSnapshot(client, id);
    requireAppointed(task, accounts, actor.id);
    return view(client, task, actor.id);
  });
}

/** Accepts the exact agreement with this digest. Accepting again changes nothing. */
export function acceptAppointment(id: string, token: string, digest: unknown) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, id);
    requireAppointed(task, accounts, actor.id);
    if (digest !== task.digest) throw new PilotError(409, "Review the exact committed agreement before accepting the appointment.");
    const before = await view(client, task, actor.id);
    if (before.answer.state === "accepted") return before;
    if (expired(task)) throw new PilotError(409, before.accept.message!);
    await requireWallet(client, actor.id);
    await client.query("INSERT INTO vector_competitive_appointments (task_id, user_id) VALUES ($1, $2)", [id, actor.id]);
    await notify(client, { taskId: id, kind: "appointment-accepted", subject: actor.id, recipients: [task.ownerId] });
    return view(client, task, actor.id);
  });
}

export async function declineAppointment(id: string, token: string, value: unknown) {
  if (value !== undefined && typeof value !== "string") throw new PilotError(400, "Give the reason as text.");
  const reason = value?.trim() || null;
  if (reason && (reason.length > 500 || reason.includes("\0"))) throw new PilotError(400, "Give the reason in at most 500 characters.");
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, id);
    requireAppointed(task, accounts, actor.id);
    const { answer } = await view(client, task, actor.id);
    if (answer.state === "accepted") throw new PilotError(409, "You have accepted this appointment. The sponsor relies on that, so it cannot be withdrawn.");
    if (answer.state === "pending") {
      await client.query("INSERT INTO vector_appointment_refusals (task_id, user_id, reason) VALUES ($1, $2, $3)", [id, actor.id, reason]);
      await notify(client, { taskId: id, kind: "appointment-declined", subject: actor.id, recipients: [task.ownerId] });
    }
    return view(client, task, actor.id);
  });
}
