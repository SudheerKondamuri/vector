/**
 * Assigned tasks: participants say how they would do the work, and the sponsor chooses one at a time. Choosing somebody gives
 * them the same reservation that others take themselves, so everything after it (materials, submitting, payment) is the same.
 * A proposal is read by its author and the sponsor only.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { object, onlyKeys } from "../platform/request.ts";
import { PilotError } from "../platform/errors.ts";
import type { MarketTask } from "./funding.ts";
import { insertReservation, marketSnapshot, marketTask, participantConflict, requireOpen } from "./marketplace.ts";
import { notify } from "./notifications.ts";
import { participationLimits } from "./policies.ts";
import { chainTransaction, transaction } from "./service.ts";
import { linkedWallet } from "./wallet.ts";

export interface Proposal { id: string; message: string; state: "open" | "withdrawn" | "declined" | "accepted"; reply: string | null; createdAt: Date; closedAt: Date | null }

/** One person cannot fill a sponsor's list. */
const MAX_PROPOSALS_PER_ACCOUNT = 3;
const columns = 'p.id, p.message, p.state, p.reply, p.created_at AS "createdAt", p.closed_at AS "closedAt"';
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The account's latest proposal for a task. */
export async function ownProposal(client: PoolClient, taskId: string, operatorId: string) {
  const { rows: [row] } = await client.query<Proposal>(`SELECT ${columns} FROM vector_proposals p WHERE p.task_id = $1 AND p.operator_id = $2 ORDER BY p.created_at DESC LIMIT 1`, [taskId, operatorId]);
  return row ?? null;
}

function requireAssigned(task: MarketTask) {
  if (participationLimits(task.policies).mode !== "assigned") throw new PilotError(409, "This task takes no proposals. Reserve it instead.", undefined, undefined, "not-assigned");
}

async function hasSlot(client: PoolClient, taskId: string, operatorId: string) {
  return Boolean((await client.query(`SELECT FROM vector_competitive_reservations WHERE task_id = $1 AND operator_id = $2
    AND (state = 'consumed' OR (state = 'active' AND expires_at > clock_timestamp()))`, [taskId, operatorId])).rowCount);
}

export async function sendProposal(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["manifestHash", "message"]);
  const { manifestHash, message } = input;
  if (typeof message !== "string" || message.trim().length < 20 || message.length > 4000 || message.includes("\0")) throw new PilotError(400, "Say how you would do this work in 20 to 4,000 characters.");
  return chainTransaction(token, { scope: "reservations:write", taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    if (manifestHash !== task.digest) throw new PilotError(409, "Accept the current manifest hash to send a proposal.");
    if (participantConflict(task, actor.id)) throw new PilotError(403, "Sponsors and appointed reviewers cannot take part in their own task.");
    requireAssigned(task);
    await requireOpen(client, task, chain);
    if (!(await linkedWallet(client, actor.id))) throw new PilotError(409, "Link your payout wallet using a human session first.", undefined, undefined, "wallet-required");
    if (await hasSlot(client, taskId, actor.id)) throw new PilotError(409, "You already have this task.");
    const { rows: [{ count, open }] } = await client.query<{ count: number; open: boolean }>("SELECT count(*)::int AS count, coalesce(bool_or(state = 'open'), false) AS open FROM vector_proposals WHERE task_id = $1 AND operator_id = $2", [taskId, actor.id]);
    if (open) throw new PilotError(409, "Your proposal is waiting for the sponsor. Withdraw it to send a different one.", undefined, undefined, "proposal-sent");
    if (count >= MAX_PROPOSALS_PER_ACCOUNT) throw new PilotError(409, `You have sent ${MAX_PROPOSALS_PER_ACCOUNT} proposals for this task. No more are accepted.`, undefined, undefined, "proposal-limit");
    const id = randomUUID();
    await client.query("INSERT INTO vector_proposals (id, task_id, operator_id, message) VALUES ($1,$2,$3,$4)", [id, taskId, actor.id, message.trim()]);
    await notify(client, { taskId, kind: "proposal-received", subject: id, recipients: [task.ownerId], detail: { proposalId: id } });
    return { proposal: (await ownProposal(client, taskId, actor.id))! };
  });
}

export function withdrawProposal(taskId: string, token: string) {
  return transaction(token, async (client, actor) => {
    await marketTask(client, taskId);
    const result = await client.query("UPDATE vector_proposals SET state = 'withdrawn', closed_at = clock_timestamp() WHERE task_id = $1 AND operator_id = $2 AND state = 'open'", [taskId, actor.id]);
    return { withdrawn: Boolean(result.rowCount) };
  }, "reservations:write");
}

/** For the sponsor: every proposal, with what this platform has recorded about its author on other funded tasks. */
export function listProposals(taskId: string, token: string) {
  return transaction(token, async (client, actor) => {
    const task = await marketSnapshot(client, taskId);
    if (task.ownerId !== actor.id) throw new PilotError(404, "Competitive task not found.");
    requireAssigned(task);
    const { rows } = await client.query(`SELECT ${columns}, a.name AS "participant",
        CASE WHEN r.state = 'active' AND r.expires_at <= clock_timestamp() THEN 'expired' ELSE r.state END AS "reservation", r.expires_at AS "holdsUntil",
        jsonb_build_object(
          'submitted', (SELECT count(DISTINCT s.task_id) FROM vector_competitive_submissions s WHERE s.operator_id = p.operator_id),
          'won', (SELECT count(*) FROM vector_competitive_resolutions x JOIN vector_competitive_submissions s ON s.task_id = x.task_id AND s.operator_id = p.operator_id
            AND s.id::text = convert_from(x.content, 'UTF8')::jsonb->>'winner'),
          'lapsed', (SELECT count(*) FROM vector_competitive_reservations l WHERE l.operator_id = p.operator_id AND (l.state = 'expired' OR (l.state = 'active' AND l.expires_at <= clock_timestamp())))) AS record
      FROM vector_proposals p JOIN vector_accounts a ON a.id = p.operator_id LEFT JOIN vector_competitive_reservations r ON r.proposal_id = p.id
      WHERE p.task_id = $1 AND p.state <> 'withdrawn' ORDER BY (p.state = 'open') DESC, p.created_at LIMIT 200`, [taskId]);
    const { rows: [{ taken }] } = await client.query<{ taken: boolean }>("SELECT vector_competitive_slots_used($1) > 0 AS taken", [taskId]);
    return { proposals: rows, taken };
  });
}

export async function decideProposal(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["proposalId", "decision", "reply"]);
  const { proposalId, decision, reply } = input;
  if (typeof proposalId !== "string" || !uuid.test(proposalId) || (decision !== "accept" && decision !== "decline")) throw new PilotError(400, "Name a proposal, and accept or decline it.");
  if (reply !== undefined && (typeof reply !== "string" || !reply.trim() || reply.length > 2000 || reply.includes("\0"))) throw new PilotError(400, "Write a reply of at most 2,000 characters, or leave it out.");
  return chainTransaction(token, { taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    if (task.ownerId !== actor.id) throw new PilotError(404, "Competitive task not found.");
    requireAssigned(task);
    const { rows: [proposal] } = await client.query<{ operatorId: string; state: string }>('SELECT operator_id AS "operatorId", state FROM vector_proposals WHERE id = $1 AND task_id = $2', [proposalId, taskId]);
    if (!proposal) throw new PilotError(404, "Proposal not found.");
    if (proposal.state !== "open") throw new PilotError(409, `This proposal was already ${proposal.state}.`, undefined, undefined, "proposal-closed");
    const accept = decision === "accept";
    if (accept) {
      await requireOpen(client, task, chain);
      const { rows: [{ taken }] } = await client.query<{ taken: boolean }>("SELECT vector_competitive_slots_used($1) > 0 AS taken", [taskId]);
      if (taken) throw new PilotError(409, "Somebody is working on this task. You can choose again if they do not finish.", undefined, undefined, "full");
    }
    await client.query("UPDATE vector_proposals SET state = $2, reply = $3, closed_at = clock_timestamp() WHERE id = $1", [proposalId, accept ? "accepted" : "declined", typeof reply === "string" ? reply.trim() : null]);
    let reservation = null;
    if (accept) {
      await client.query("UPDATE vector_competitive_reservations SET state = 'expired', closed_at = clock_timestamp() WHERE task_id = $1 AND state = 'active' AND expires_at <= clock_timestamp()", [taskId]);
      reservation = await insertReservation(client, task, proposal.operatorId, (await linkedWallet(client, proposal.operatorId))!, proposalId);
    }
    await notify(client, { taskId, kind: accept ? "proposal-accepted" : "proposal-declined", subject: proposalId, recipients: [proposal.operatorId], detail: { proposalId } });
    return { decided: accept ? "accepted" : "declined", ...(reservation ? { holdsUntil: reservation.expiresAt } : {}) };
  });
}
