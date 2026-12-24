/**
 * The attestor (policy standing-outcome@1, @4; docs/VECTOR_SETTLEMENT_DESIGN.md). It runs as a process of its own
 * (worker/attestor.ts), the only one that holds the attestor key. For each agreement that names its address it
 *
 * - signs the final outcome as a proposal, after deriving it again from the recorded evidence and decisions,
 * - agrees to a payment that the sponsor released, after the same check,
 * - withdraws from the agreement when somebody announced an outcome that it did not sign, which means that its key was stolen
 *   or used elsewhere. That cancels the announcement while it still waits.
 *
 * What the key can do: announce any outcome in any agreement that names it. Reviewers can settle first for 48 hours, and the
 * watch above cancels a foreign announcement. It cannot take money, change terms, or pay at once without the sponsor. What this
 * process does not do: evaluate work again. It trusts the evidence in the database, as the reviewers and the sponsor do.
 */
import { performance } from "node:perf_hooks";
import { createWalletClient, hashTypedData, http, type Hex, type LocalAccount } from "viem";
import { baseSepolia, foundry } from "viem/chains";
import type { Pool, PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { competitionRpc, fundingKey, marketColumns, marketTables, type MarketTask } from "./funding.ts";
import { chainTimes, settlementEnd } from "./lifecycle.ts";
import { marketTask } from "./marketplace.ts";
import { inspectTasks } from "./observation.ts";
import { STANDING_SETTLEMENT_POLICY } from "./policies.ts";
import { challengeClosed, establishedOutcome, readResolution, reviewClock, type ResolutionDocument } from "./review.ts";
import { processTransaction } from "./service.ts";
import { outcomeSignatures, outcomeTypedData, retirementTypedData, standingCalls, storeSignature, tellEverybody } from "./settlement.ts";

export type AttestorEvent = { taskId: string; action: "signed" | "agreed" | "withdrew" | "refused"; detail?: string };
type Transaction = { to: string; data: Hex };

/** The parts of an outcome that decide who receives the reward. The evidence of others may still have changed since it was frozen. */
const decisive = ({ decision, winner, recipient, artifactHash, escrowKey, manifestHash }: ResolutionDocument) => JSON.stringify([decision, winner, recipient, artifactHash, escrowKey, manifestHash]);

/** Derives the frozen outcome again. Returns why it cannot be signed, or null. */
async function objection(client: PoolClient, task: MarketTask, clock: Awaited<ReturnType<typeof reviewClock>>, frozen: ResolutionDocument) {
  if (frozen.manifestHash !== task.digest || frozen.escrowKey !== fundingKey(task.sponsor!, task.digest)) return "it belongs to another agreement";
  try {
    // A reviewer's choice among eligible entries is part of the record. That the entry is eligible is checked again.
    const derived = await establishedOutcome(client, task, clock, frozen.reviewerId ? { reviewer: { id: frozen.reviewerId, reason: frozen.reason ?? "" }, selection: frozen.winner ?? undefined } : {});
    return decisive(derived) === decisive(frozen) ? null : "the recorded evidence leads to a different outcome";
  } catch (error) {
    if (error instanceof PilotError && error.status === 409) return `the recorded evidence does not lead to an outcome (${error.message})`;
    throw error;
  }
}

/** One pass over the open agreements that name this attestor. `send`: whether to send its own transactions, which needs test ether. */
export async function attest(pool: Pool, account: LocalAccount, options: { send?: boolean; limit?: number } = {}): Promise<AttestorEvent[]> {
  const address = account.address.toLowerCase();
  const { rows: tasks } = await pool.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables}
    WHERE t.state = 'committed' AND f.task_id IS NOT NULL AND convert_from(m.content, 'UTF8')::jsonb->'policies'->'settlement'->>'id' = $1
      AND convert_from(m.content, 'UTF8')::jsonb->'settlement'->>'attestor' = $2
      AND (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) = 1
      -- Nothing can be announced before, and only a payment that the sponsor released can be signed before.
      AND (EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = t.id) OR ${challengeClosed})
    ORDER BY (t.draft->>'submissionDeadline')::timestamptz, t.id LIMIT $3`, [STANDING_SETTLEMENT_POLICY, address, options.limit ?? 500]);
  if (!tasks.length) return [];
  const events: AttestorEvent[] = [];
  const observed = await inspectTasks(tasks, performance.now());
  for (const { id, ...task } of tasks) {
    const observation = observed.get(id);
    if (!observation || observation instanceof PilotError || observation.status !== 1 || observation.attestorRetired) continue;
    if (!observation.readyAt && !task.resolved) continue;
    const result = await processTransaction(id, (client, chain) => attestTask(client, id, account, chain));
    events.push(...result.events);
    if (options.send && result.transaction) await sendOnce(account, task.profile, result.transaction).catch((error: unknown) => {
      events.push({ taskId: id, action: "refused", detail: `the transaction could not be sent (${(error as Error).message.split("\n")[0].slice(0, 160)})` });
    });
  }
  return events;
}

async function attestTask(client: PoolClient, id: string, account: LocalAccount, chain: Parameters<typeof reviewClock>[2]): Promise<{ events: AttestorEvent[]; transaction?: Transaction }> {
  const address = account.address.toLowerCase();
  const task = await marketTask(client, id);
  const clock = await reviewClock(client, task, chain);
  const { observation, headTimestamp: head } = clock;
  if (observation.attestorRetired) return { events: [] };
  const resolution = await readResolution(client, id);
  const signatures = await outcomeSignatures(client, id);
  const mine = (kind: "proposal" | "release-attestor") => signatures.find(item => item.kind === kind && item.signer === address && item.resolutionDigest === resolution?.digest);
  const proposal = resolution && outcomeTypedData(task.profile, resolution.document, resolution.digest, "Proposal");

  if (observation.readyAt) {
    if (mine("proposal") && proposal && observation.proposal === hashTypedData(proposal)) return { events: [] };
    if (head >= observation.readyAt) return { events: [{ taskId: id, action: "refused", detail: "an outcome that this attestor did not sign can already be executed" }] };
    const known = signatures.find(item => item.kind === "retirement" && item.signer === address)?.signature;
    const signature = known ?? await account.signTypedData(retirementTypedData(task.profile, task.escrowKey!));
    if (!known) {
      await storeSignature(client, id, "retirement", address, null, signature);
      await tellEverybody(client, task, "announcement-disputed", observation.proposal!);
    }
    return { events: known ? [] : [{ taskId: id, action: "withdrew", detail: "an outcome was announced that this attestor did not sign" }], transaction: standingCalls.retire(task.profile, task.escrowKey!, signature) };
  }
  if (!resolution || !proposal) return { events: [] };
  const release = signatures.find(item => item.kind === "release-sponsor" && item.resolutionDigest === resolution.digest);
  const wanted = { release: Boolean(release && !mine("release-attestor")), proposal: head >= chainTimes(task.draft).challengeEnd && head < settlementEnd(task.draft, observation) && !mine("proposal") };
  const events: AttestorEvent[] = [];
  if (wanted.release || wanted.proposal) {
    const problem = await objection(client, task, clock, resolution.document);
    if (problem) return { events: [{ taskId: id, action: "refused", detail: problem }] };
    if (wanted.release) {
      await storeSignature(client, id, "release-attestor", address, resolution.digest, await account.signTypedData(outcomeTypedData(task.profile, resolution.document, resolution.digest, "Release")));
      await tellEverybody(client, task, "release-ready", resolution.digest);
      events.push({ taskId: id, action: "agreed" });
    }
    if (wanted.proposal) {
      await storeSignature(client, id, "proposal", address, resolution.digest, await account.signTypedData(proposal));
      await tellEverybody(client, task, "outcome-signed", resolution.digest);
      events.push({ taskId: id, action: "signed" });
    }
  }
  const signed = (await outcomeSignatures(client, id)).find(item => item.kind === "proposal" && item.signer === address && item.resolutionDigest === resolution.digest);
  return { events, ...(signed && head >= chainTimes(task.draft).challengeEnd ? { transaction: standingCalls.propose(task.profile, proposal.message, signed.signature) } : {}) };
}

const sent = new Map<string, number>();
/** Sends one of the attestor's own transactions, at most every ten minutes until the chain shows its effect. Needs test ether for fees. */
async function sendOnce(account: LocalAccount, profile: MarketTask["profile"], { to, data }: Transaction) {
  if (performance.now() - (sent.get(data) ?? -Infinity) < 600_000) return;
  const rpc = competitionRpc(profile);
  if (await rpc.getBalance({ address: account.address }) === BigInt(0)) return;
  const wallet = createWalletClient({ account, chain: profile.chainId === 31337 ? foundry : baseSepolia, transport: http(process.env.VECTOR_COMPETITIVE_RPC_URL) });
  // Estimating first means that a transaction which would fail costs nothing.
  const gas = await rpc.estimateGas({ account: account.address, to: to as Hex, data });
  await wallet.sendTransaction({ to: to as Hex, data, gas });
  sent.set(data, performance.now());
}

