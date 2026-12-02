import { randomUUID } from "node:crypto";
import { encodeFunctionData, erc20Abi, type Address } from "viem";
import type { PoolClient } from "pg";
import { hasReviewerGrant } from "../pilot-server/marketplace-access.ts";
import { PilotError } from "../pilot-server/errors.ts";
import { chainTimes, competitionAbi, competitionRpc, fundingKey, fundingRecord, localCompetitionProfile, marketColumns, marketTables, observeChain, observeFunding, type MarketTask } from "./funding.ts";
import { transaction } from "./service.ts";
import { linkedWallet } from "./wallet.ts";

type Reservation = { id: string; taskId: string; payoutAddress: Address; createdAt: Date; expiresAt: Date; state: string };
const reservationColumns = `id, task_id AS "taskId", payout_address AS "payoutAddress", created_at AS "createdAt", expires_at AS "expiresAt",
  CASE WHEN state = 'active' AND expires_at <= clock_timestamp() THEN 'expired' ELSE state END AS state`;
const notFound = () => new PilotError(404, "Competitive task not found.");

export async function marketTask(client: PoolClient, id: string) {
  const { rows: [task] } = await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = $1 FOR UPDATE OF t`, [id]);
  if (!task || task.state !== "committed") throw notFound();
  // Refresh the funding columns in a new READ COMMITTED snapshot after acquiring the task lock.
  return (await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = $1`, [id])).rows[0];
}

export function participantConflict(task: MarketTask, id: string) {
  return [task.ownerId, task.draft.primaryReviewerId, task.draft.backupReviewerId].includes(id);
}

export function reviewerAppointments(token: string) {
  return transaction(token, async (client, actor, accounts) => {
    if (!hasReviewerGrant(accounts, actor.id)) return { appointments: [] };
    const { rows } = await client.query(`SELECT t.id, t.draft->>'title' AS title, m.digest AS "manifestHash",
      EXISTS (SELECT FROM vector_competitive_appointments a WHERE a.task_id = t.id AND a.user_id = $1) AS accepted
      FROM vector_competitive_tasks t JOIN vector_competitive_manifests m ON m.task_id = t.id
      WHERE t.state = 'committed' AND (t.draft->>'primaryReviewerId' = $1 OR t.draft->>'backupReviewerId' = $1)
      ORDER BY t.created_at DESC`, [actor.id]);
    return { appointments: rows };
  });
}

export function reviewAppointment(id: string, token: string, accept: boolean, digest?: unknown) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, id);
    if (!hasReviewerGrant(accounts, actor.id) || (actor.id !== task.draft.primaryReviewerId && actor.id !== task.draft.backupReviewerId)) throw notFound();
    const { rows: [manifest] } = await client.query<{ content: Buffer }>("SELECT content FROM vector_competitive_manifests WHERE task_id = $1", [id]);
    if (accept) {
      if (digest !== task.digest) throw new PilotError(409, "Review the exact committed agreement before accepting the appointment.");
      if (!(await linkedWallet(client, actor.id))) throw new PilotError(409, "Link your competitive wallet before accepting the appointment.");
      await client.query("INSERT INTO vector_competitive_appointments (task_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, actor.id]);
    }
    return { manifest: JSON.parse(manifest.content.toString("utf8")), manifestHash: task.digest };
  });
}

export function planFunding(id: string, token: string) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, id);
    if (task.ownerId !== actor.id) throw notFound();
    const rpc = competitionRpc(task.profile);
    const contract = task.profile.contractAddress as Address;
    const asset = task.profile.tokenAddress as Address;
    const { submissionEnd, reviewSeconds, challengeSeconds } = chainTimes(task.draft);
    const amount = BigInt(task.draft.rewardAtomic!);
    const sponsor = await linkedWallet(client, actor.id);
    if (!sponsor) throw new PilotError(409, "Link your competitive wallet to fund the reward.");
    const primary = task.draft.primaryReviewerId!;
    const backup = task.draft.backupReviewerId!;
    if (!hasReviewerGrant(accounts, primary) || !hasReviewerGrant(accounts, backup)) throw new PilotError(409, "Both reviewers must hold an active grant.");
    const { rows: appointments } = await client.query<{ user_id: string; address: Address }>(`SELECT a.user_id, w.address
      FROM vector_competitive_appointments a JOIN vector_competitive_wallets w USING(user_id) WHERE a.task_id = $1`, [id]);
    const primaryWallet = appointments.find(item => item.user_id === primary)?.address;
    const backupWallet = appointments.find(item => item.user_id === backup)?.address;
    if (!primaryWallet || !backupWallet) throw new PilotError(409, "Both appointed reviewers must accept the committed agreement.");

    let allowance: bigint;
    try {
      const [network, latest, chainAsset, approved] = await Promise.all([rpc.getChainId(), rpc.getBlock(),
        rpc.readContract({ address: contract, abi: competitionAbi, functionName: "token" }),
        rpc.readContract({ address: asset, abi: erc20Abi, functionName: "allowance", args: [sponsor, contract] })]);
      if (network !== task.profile.chainId || chainAsset.toLowerCase() !== asset) throw new Error();
      if (latest.timestamp >= submissionEnd || Date.now() >= Date.parse(task.draft.submissionDeadline!)) {
        throw new PilotError(409, "The submission deadline has passed.");
      }
      allowance = approved;
    } catch (error) {
      if (error instanceof PilotError) throw error;
      throw new PilotError(503, "The configured chain and escrow could not be verified.");
    }
    const escrowKey = fundingKey(sponsor, task.digest);
    const intent = fundingRecord(task);
    if (intent) {
      if (await observeFunding(client, task)) throw new PilotError(409, "The committed reward is already recorded on chain.");
    } else {
      await client.query(`INSERT INTO vector_competitive_funding (task_id, sponsor, primary_wallet, backup_wallet, escrow_key)
        VALUES ($1, $2, $3, $4, $5)`, [id, sponsor, primaryWallet, backupWallet, escrowKey]);
    }
    return { escrowKey, chainId: task.profile.chainId, from: sponsor,
      approval: allowance >= amount ? null : { to: asset, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, amount] }) },
      funding: { to: contract, data: encodeFunctionData({ abi: competitionAbi, functionName: "fund", args: [
        `0x${task.digest}`, amount, primaryWallet, backupWallet, submissionEnd, reviewSeconds, challengeSeconds,
      ] }) },
    };
  });
}

const chainLabels = ["awaiting-confirmation", "confirmed", "paid", "refunded", "unresolved"] as const;

export function fundingStatus(id: string, token: string) {
  return transaction(token, async (client, actor) => {
    const task = await marketTask(client, id);
    if (task.ownerId !== actor.id) throw notFound();
    if (!task.escrowKey) return { status: "awaiting-funding", enabled: localCompetitionProfile(task.profile) && Boolean(process.env.VECTOR_COMPETITIVE_RPC_URL) };
    return { status: chainLabels[await observeFunding(client, task)], escrowKey: task.escrowKey, enabled: true };
  });
}

async function projection(client: PoolClient, task: MarketTask) {
  const { rows: [{ used }] } = await client.query<{ used: number }>(`SELECT count(*)::int AS used FROM vector_competitive_reservations
    WHERE task_id = $1 AND (state = 'consumed' OR (state = 'active' AND expires_at > clock_timestamp()))`, [task.id]);
  const { title, objective, scope, deliverables, criteria, selection, capacity, submissionDeadline, rewardAtomic } = task.draft;
  return { id: task.id, title, objective, scope, deliverables, criteria, selection, capacity, submissionDeadline, rewardAtomic,
    chainId: task.profile.chainId, tokenAddress: task.profile.tokenAddress, manifestHash: task.digest, availableSlots: capacity! - used, status: "funded" };
}

function beforeDeadline(task: MarketTask) { return Date.now() < Date.parse(task.draft.submissionDeadline!); }

export async function requireOpen(client: PoolClient, task: MarketTask) {
  if (!beforeDeadline(task)) throw new PilotError(409, "Competitive participation is closed.");
  const observation = await observeChain(client, task);
  if (observation?.status !== 1 || observation.timestamp >= chainTimes(task.draft).submissionEnd) throw new PilotError(409, "Competitive participation is closed.");
}

export function discover(token: string) {
  return transaction(token, async (client) => {
    const { rows } = await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.state = 'committed'
      AND f.task_id IS NOT NULL AND (t.draft->>'submissionDeadline')::timestamptz > statement_timestamp() ORDER BY t.created_at DESC LIMIT 50`);
    // A task with an unavailable or reorganized chain must not appear as open.
    const tasks = [];
    for (const row of rows) {
      const task = await marketTask(client, row.id);
      const observation = await observeChain(client, task).catch(error => {
        if (!(error instanceof PilotError) || error.status !== 503) throw error;
        return null;
      });
      if (observation?.status === 1 && beforeDeadline(task) && observation.timestamp < chainTimes(task.draft).submissionEnd) tasks.push(await projection(client, task));
    }
    return { tasks };
  }, "tasks:read");
}

export function discoverTask(id: string, token: string) {
  return transaction(token, async (client, actor) => {
    const task = await marketTask(client, id);
    const observation = await observeChain(client, task);
    if (!beforeDeadline(task) || observation?.status !== 1 || observation.timestamp >= chainTimes(task.draft).submissionEnd) throw notFound();
    return { task: await projection(client, task), reservation: await activeReservation(client, id, actor.id) };
  }, "tasks:read");
}

export async function activeReservation(client: PoolClient, id: string, operator: string) {
  const { rows: [row] } = await client.query<Reservation>(`SELECT ${reservationColumns} FROM vector_competitive_reservations
    WHERE task_id = $1 AND operator_id = $2 AND (state = 'consumed' OR (state = 'active' AND expires_at > clock_timestamp()))`, [id, operator]);
  return row ?? null;
}

export function reserveSlot(id: string, token: string, digest: unknown) {
  return transaction(token, async (client, actor) => {
    const task = await marketTask(client, id);
    if (digest !== task.digest) throw new PilotError(409, "Accept the current manifest hash to reserve a slot.");
    if (participantConflict(task, actor.id)) throw new PilotError(403, "Sponsors and appointed reviewers cannot enter their own competition.");
    await requireOpen(client, task);
    const existing = await activeReservation(client, id, actor.id);
    if (existing) return { reservation: existing };
    const address = await linkedWallet(client, actor.id);
    if (!address) throw new PilotError(409, "Link your competitive payout wallet using a human session.");
    if ((await projection(client, task)).availableSlots <= 0) throw new PilotError(409, "There are no open submission slots.");
    await client.query(`UPDATE vector_competitive_reservations SET state = 'expired', closed_at = clock_timestamp()
      WHERE task_id = $1 AND state = 'active' AND expires_at <= clock_timestamp()`, [id]);
    const { rows: [reservation] } = await client.query<Reservation>(`INSERT INTO vector_competitive_reservations
      (id, task_id, operator_id, payout_address, expires_at, created_at)
      SELECT $1, $2, $3, $4, least($5::timestamptz, now_at + interval '30 minutes'), now_at
      FROM (SELECT clock_timestamp() AS now_at) instant WHERE $5::timestamptz > now_at RETURNING ${reservationColumns}`,
    [randomUUID(), id, actor.id, address, task.draft.submissionDeadline]);
    if (!reservation) throw new PilotError(409, "The submission deadline has passed.");
    return { reservation };
  }, "reservations:write");
}

export function releaseSlot(id: string, token: string) {
  return transaction(token, async (client, actor) => {
    await marketTask(client, id);
    const result = await client.query(`UPDATE vector_competitive_reservations SET
      state = CASE WHEN expires_at <= clock_timestamp() THEN 'expired' ELSE 'released' END, closed_at = clock_timestamp()
      WHERE task_id = $1 AND operator_id = $2 AND state = 'active'`, [id, actor.id]);
    return { released: Boolean(result.rowCount) };
  }, "reservations:write");
}

export function participationHistory(token: string) {
  return transaction(token, async (client, actor) => {
    const { rows } = await client.query<Reservation & { title: string; submissionId: string | null }>(`SELECT r.id, r.task_id AS "taskId",
      r.payout_address AS "payoutAddress", r.created_at AS "createdAt", r.expires_at AS "expiresAt",
      CASE WHEN r.state = 'active' AND r.expires_at <= clock_timestamp() THEN 'expired' ELSE r.state END AS state,
      t.draft->>'title' AS title, s.id AS "submissionId" FROM vector_competitive_reservations r
      JOIN vector_competitive_tasks t ON t.id=r.task_id LEFT JOIN vector_competitive_submissions s ON s.reservation_id=r.id
      WHERE r.operator_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [actor.id]);
    return { reservations: rows };
  }, "tasks:read");
}

export function participationInput(taskId: string, token: string, inputId?: string) {
  return transaction(token, async (client, actor) => {
    const task = await marketTask(client, taskId);
    if (!(await activeReservation(client, taskId, actor.id))) throw notFound();
    await requireOpen(client, task);
    if (inputId) {
      const { rows: [file] } = await client.query<{ name: string; content: Buffer; digest: string }>(`SELECT name, content, digest
        FROM vector_competitive_inputs WHERE task_id = $1 AND id = $2`, [taskId, inputId]);
      if (!file) throw notFound();
      return { file };
    }
    const { rows: [manifest] } = await client.query<{ content: Buffer }>("SELECT content FROM vector_competitive_manifests WHERE task_id = $1", [taskId]);
    return { file: { name: `vector-manifest-${taskId}.json`, content: manifest.content, digest: task.digest } };
  }, "tasks:read");
}
