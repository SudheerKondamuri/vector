/**
 * The attestor (policy standing-outcome@1, @4; docs/VECTOR_SETTLEMENT_DESIGN.md). It runs as a process of its own
 * (worker/attestor.ts), the only one that holds the attestor key. For each agreement that names its address it
 *
 * - signs the final outcome as a proposal, after deriving it again from the recorded evidence and decisions,
 * - agrees to a payment that the sponsor released, after the same check,
 * - withdraws from the agreement when an outcome was announced that is not the recorded one, which means that its key was stolen
 *   or used elsewhere. That cancels the announcement while it still waits. After a restore from a backup it leaves alone what was
 *   announced at a time whose records were lost (restores.ts) and reports it: `withdraw` is then for the operator to call,
 * - and sends these transactions, as well as the payment or refund they lead to, so that nobody else needs ether for fees. Anybody
 *   else can send them too.
 *
 * What the key can do: announce any outcome in any agreement that names it. Reviewers can settle first for 48 hours, and the
 * watch above cancels a foreign announcement. It cannot take money, change terms, or pay at once without the sponsor. What this
 * process does not do: evaluate work again. It trusts the evidence in the database, as the reviewers and the sponsor do.
 */
import { performance } from "node:perf_hooks";
import { createWalletClient, hashTypedData, http, type Address, type Hex, type LocalAccount } from "viem";
import { baseSepolia, foundry } from "viem/chains";
import type { Pool, PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { competitionRpc, fundingKey, marketColumns, marketTables, type MarketTask } from "./funding.ts";
import { chainTimes, settlementEnd } from "./lifecycle.ts";
import { marketTask } from "./marketplace.ts";
import { inspectTasks } from "./observation.ts";
import { STANDING_SETTLEMENT_POLICY, standingTerms } from "./policies.ts";
import { resumeRecords } from "./restores.ts";
import { challengeClosed, establishedOutcome, readResolution, reviewClock, type ResolutionDocument } from "./review.ts";
import { processTransaction } from "./service.ts";
import { lostAnnouncement, outcomeSignatures, outcomeTypedData, retirementTypedData, standingCalls, storeSignature, tellEverybody } from "./settlement.ts";
import { settlementProfile } from "./validation.ts";

/**
 * `refused`: the records do not support signing. `kept`: an announcement was not cancelled although no record leads to it, because the
 * records of that time were lost. `failed`: this pass could not handle the agreement, and the next one tries again.
 */
export type AttestorEvent = { taskId: string; action: "signed" | "agreed" | "withdrew" | "sent" | "refused" | "kept" | "failed"; detail?: string };
type Transaction = { to: string; data: Hex };
/** Sends a transaction and returns its hash, or null if it was left alone. */
export type Send = (profile: MarketTask["profile"], transaction: Transaction) => Promise<string | null>;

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

/**
 * One pass over every open agreement that names this attestor, `limit` at a time. `send`: what sends its transactions
 * (attestorSender). The watch for foreign announcements must not depend on another process or on how much there is to do. So the
 * selection leaves out only what cannot be announced or signed yet and what is settled; the live chain decides the rest.
 */
export async function attest(pool: Pool, account: LocalAccount, options: { send?: Send; limit?: number } = {}): Promise<AttestorEvent[]> {
  const events: AttestorEvent[] = [];
  const limit = options.limit ?? 200;
  for (let after = "00000000-0000-0000-0000-000000000000"; ;) {
    const tasks = await openAgreements(pool, account.address.toLowerCase(), after, limit);
    if (!tasks.length) return events;
    after = tasks.at(-1)!.id;
    const observed = await inspectTasks(tasks, performance.now());
    const live = tasks.flatMap(({ id, resolved, profile }) => {
      const observation = observed.get(id);
      if (!observation || observation instanceof PilotError) {
        events.push({ taskId: id, action: "failed", detail: "the chain did not answer" });
        return [];
      }
      return observation.status === 1 && !observation.attestorRetired && (observation.readyAt || resolved) ? [{ id, profile, announced: Boolean(observation.readyAt) }] : [];
    });
    // Lost records end at the first look at the chain, whichever process takes it.
    const heads = new Map<number, bigint>();
    for (const { id, profile } of tasks) {
      const observation = observed.get(id);
      if (observation && !(observation instanceof PilotError)) heads.set(profile.chainId, observation.headTimestamp);
    }
    for (const [chainId, head] of heads) await resumeRecords(pool, chainId, head);
    // An announcement that must be cancelled has a deadline, so those come first.
    for (const { id, profile } of live.sort((a, b) => Number(b.announced) - Number(a.announced))) {
      try {
        const result = await processTransaction(id, (client, chain) => attestTask(client, id, account, chain));
        events.push(...result.events);
        const hash = result.transaction && await options.send?.(profile, result.transaction);
        if (hash) events.push({ taskId: id, action: "sent", detail: hash });
      } catch (error) { events.push({ taskId: id, action: "failed", detail: (error as Error).message.split("\n")[0].slice(0, 160) }); }
    }
  }
}

async function openAgreements(pool: Pool, address: string, after: string, limit: number) {
  const { rows } = await pool.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables}
    WHERE t.state = 'committed' AND f.task_id IS NOT NULL AND convert_from(m.content, 'UTF8')::jsonb->'policies'->'settlement'->>'id' = $1
      AND convert_from(m.content, 'UTF8')::jsonb->'settlement'->>'attestor' = $2
      AND NOT EXISTS (SELECT FROM vector_competitive_chain_cursors c WHERE c.task_id = t.id AND c.complete)
      -- Nothing can be announced before, and only a payment that the sponsor released can be signed before.
      AND (EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = t.id) OR ${challengeClosed})
      AND t.id > $3::uuid
    ORDER BY t.id LIMIT $4`, [STANDING_SETTLEMENT_POLICY, address, after, limit]);
  return rows;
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
    const known = signatures.find(item => item.kind === "retirement" && item.signer === address)?.signature;
    const ready = head >= observation.readyAt;
    // The recorded outcome is right whoever announced it. Our signature is missing if the database is older than the announcement.
    if (proposal && observation.proposal === hashTypedData(proposal) && (mine("proposal") || !await objection(client, task, clock, resolution.document))) {
      return { events: [], ...(ready ? { transaction: standingCalls.execute(task.profile, proposal.message) } : {}) };
    }
    const lost = known ? null : await lostAnnouncement(client, task, resolution, observation);
    if (lost) {
      return { events: [{ taskId: id, action: "kept", detail: `an outcome was announced at a time whose records were lost${lost.outcome ? ` (${lost.outcome.decision}, to ${lost.outcome.recipient})` : ""}. If it is wrong, withdraw from the agreement` }],
        ...(ready && lost.outcome ? { transaction: standingCalls.execute(task.profile, lost.outcome.typedData.message) } : {}) };
    }
    if (ready) return { events: [{ taskId: id, action: "refused", detail: "an outcome that this attestor did not sign can already be executed" }] };
    const signature = known ?? await signWithdrawal(client, task, account);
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
  const stored = await outcomeSignatures(client, id);
  const signed = (kind: "proposal" | "release-attestor") => stored.find(item => item.kind === kind && item.signer === address && item.resolutionDigest === resolution.digest)?.signature;
  const [agreed, announced] = [signed("release-attestor"), signed("proposal")];
  const transaction = release && agreed ? standingCalls.release(task.profile, outcomeTypedData(task.profile, resolution.document, resolution.digest, "Release").message, release.signature, agreed)
    : announced && head >= chainTimes(task.draft).challengeEnd ? standingCalls.propose(task.profile, proposal.message, announced) : undefined;
  return { events, transaction };
}

async function signWithdrawal(client: PoolClient, task: MarketTask, account: LocalAccount) {
  const signature = await account.signTypedData(retirementTypedData(task.profile, task.escrowKey!));
  if (await storeSignature(client, task.id, "retirement", account.address, null, signature)) await tellEverybody(client, task, "announcement-disputed", task.escrowKey!);
  return signature;
}

/** Withdraws from one agreement because the operator says so. It cancels an announcement that still waits, and cannot be undone. */
export async function withdraw(account: LocalAccount, id: string, send: Send): Promise<AttestorEvent[]> {
  const { profile, transaction } = await processTransaction(id, async (client, chain) => {
    const task = await marketTask(client, id);
    if (standingTerms(task.policies)?.attestor !== account.address.toLowerCase()) throw new PilotError(409, "This agreement does not name this attestor.");
    const { observation, headTimestamp } = await reviewClock(client, task, chain);
    if (observation.attestorRetired) throw new PilotError(409, "The attestor already withdrew from this agreement.");
    if (observation.readyAt && headTimestamp >= observation.readyAt) throw new PilotError(409, "It is too late: the announced outcome can already be executed.");
    return { profile: task.profile, transaction: standingCalls.retire(task.profile, task.escrowKey!, await signWithdrawal(client, task, account)) };
  });
  const hash = await send(profile, transaction);
  return [{ taskId: id, action: "withdrew", detail: "the operator asked for it" }, ...(hash ? [{ taskId: id, action: "sent" as const, detail: hash }] : [])];
}

/** Sends transactions from the attestor's address, each at most every ten minutes until the chain shows its effect. Without test ether for the fees it sends nothing. */
/** Whether the attestor can pay network fees where new agreements are funded. Null if this deployment funds none. */
export async function attestorFunded(address: Address): Promise<boolean | null> {
  const profile = settlementProfile();
  return profile && await competitionRpc(profile).getBalance({ address }) > BigInt(0);
}

export function attestorSender(account: LocalAccount): Send {
  const sent = new Map<string, number>();
  return async (profile, { to, data }) => {
    if (performance.now() - (sent.get(data) ?? -Infinity) < 600_000) return null;
    const rpc = competitionRpc(profile);
    if (await rpc.getBalance({ address: account.address }) === BigInt(0)) return null;
    const wallet = createWalletClient({ account, chain: profile.chainId === 31337 ? foundry : baseSepolia, transport: http(process.env.VECTOR_COMPETITIVE_RPC_URL) });
    // Estimating first means that a transaction which would fail costs nothing.
    const gas = await rpc.estimateGas({ account: account.address, to: to as Hex, data });
    const hash = await wallet.sendTransaction({ to: to as Hex, data, gas });
    sent.set(data, performance.now());
    return hash;
  };
}

