import { encodeFunctionData, parseSignature, verifyTypedData, type Address, type Hex } from "viem";
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { competitionAbi, type MarketTask } from "./funding.ts";
import { marketSnapshot, marketTask } from "./marketplace.ts";
import type { Observation } from "./observation.ts";
import { day, readResolution, requireActiveReviewer, reviewClock, type ResolutionDocument } from "./review.ts";
import { chainTransaction, transaction } from "./service.ts";
import { database } from "./admission.ts";
import type { Directory } from "./identity.ts";
import { reconcileChain } from "./reconcile.ts";
import { appointedReviewer } from "./submissions.ts";

const zero = `0x${"0".repeat(64)}` as Hex;
const unavailable = () => new PilotError(409, "A final resolution and fresh chain confirmation are required.");
const missing = () => new PilotError(404, "Settlement is unavailable to this account.");

export function resolutionTypedData(profile: MarketTask["profile"], record: ResolutionDocument, digest: string) {
  return {
    domain: { name: "Vector Competition", version: "1", chainId: profile.chainId, verifyingContract: profile.contractAddress as Address },
    types: { Resolution: [
      { name: "escrowId", type: "bytes32" }, { name: "resolutionHash", type: "bytes32" }, { name: "artifactHash", type: "bytes32" },
      { name: "recipient", type: "address" }, { name: "outcome", type: "uint8" },
    ] } as const,
    primaryType: "Resolution" as const,
    message: { escrowId: record.escrowKey as Hex, resolutionHash: `0x${digest}` as Hex,
      artifactHash: record.artifactHash ? `0x${record.artifactHash}` as Hex : zero, recipient: record.recipient as Address, outcome: record.decision === "pay" ? 1 : 2 },
  };
}

export function settlementPlan(id: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["signature"]);
  return chainTransaction(token, { taskId: id }, async (client, actor, accounts, chain) => {
    const task = await marketTask(client, id);
    const { stage, challengeEnd, headTimestamp } = await reviewClock(client, task, chain);
    await requireActiveReviewer(client, task, accounts, actor.id, stage);
    const resolution = await readResolution(client, id);
    if (!resolution || !task.escrowKey) throw unavailable();
    const expected = stage === "primary" ? task.primary! : task.backup!;
    const expires = challengeEnd + (stage === "primary" ? day : day * BigInt(2));
    // The head timestamp comes from the same chain view as the confirmed observation.
    if (headTimestamp >= expires) throw new PilotError(409, "The signing window ended. Refresh settlement status.");
    const typedData = resolutionTypedData(task.profile, resolution.document, resolution.digest);
    if (input.signature === undefined) return { typedData, from: expected, expiresAt: Number(expires), resolutionHash: resolution.digest };
    const signature = input.signature;
    if (typeof signature !== "string" || !/^0x[0-9a-f]{130}$/i.test(signature)
      || !(await verifyTypedData({ ...typedData, address: expected, signature: signature as Hex }).catch(() => false))) {
      throw new PilotError(403, "The signature does not authorize this frozen resolution for the active reviewer wallet.");
    }
    const parsed = parseSignature(signature as Hex);
    const v = parsed.yParity === 1 ? 28 : 27;
    return { from: expected, expiresAt: Number(expires), resolutionHash: resolution.digest, transaction: { to: task.profile.contractAddress,
      data: encodeFunctionData({ abi: competitionAbi, functionName: "settle", args: [typedData.message, v, parsed.r, parsed.s] }) } };
  });
}

/**
 * Settlement status from recorded receipts and a live, validated observation. This is a read: it records nothing.
 * Receipts are written by the reconciler (`reconcile.ts`), which the worker runs and which a party can trigger with
 * POST /settlements/:id/reconcile. Until the terminal receipt is recorded the status is `awaiting-reconciliation`.
 */
async function settlementView(client: PoolClient, task: MarketTask, observation: Observation | null) {
  const resolution = await readResolution(client, task.id);
  const { rows: history } = await client.query<{ txHash: Hex; blockHash: Hex; blockNumber: string; logIndex: number; event: string; content: Record<string, string>; observedAt: Date }>(
    `SELECT tx_hash AS "txHash", block_hash AS "blockHash", block_number::text AS "blockNumber", event_index AS "logIndex", event, content, observed_at AS "observedAt"
     FROM vector_competitive_settlement_receipts WHERE task_id = $1 ORDER BY block_number, event_index, observed_at`, [task.id]);
  const { rows: [cursor] } = await client.query<{ next_block: string; complete: boolean; last_error: string | null; updated_at: Date }>(
    "SELECT next_block::text, complete, last_error, updated_at FROM vector_competitive_chain_cursors WHERE task_id = $1", [task.id]);
  const funded = history.find(item => item.event === "funded");
  const terminal = history.find(item => item.event !== "funded");
  const events = [funded, terminal].filter((item): item is NonNullable<typeof item> => Boolean(item)).map(({ observedAt: _observedAt, ...item }) => item);
  const expected = resolution && resolutionTypedData(task.profile, resolution.document, resolution.digest).message;
  const evidence = terminal?.content;
  const matched = expected && evidence && evidence.resolutionHash === expected.resolutionHash.slice(2)
    && evidence.artifactHash === expected.artifactHash.slice(2) && evidence.recipient === expected.recipient
    && terminal!.event === (expected.outcome === 1 ? "paid" : "refunded");
  const label = [null, null, "paid", "refunded", "unresolved"][observation?.status ?? 0];
  const status = !observation?.status ? "awaiting-confirmation" : observation.status === 1 ? "confirmed"
    : !terminal ? "awaiting-reconciliation" : terminal.event !== label ? "unrecognized-chain-record"
      : terminal.event === "unresolved" ? "unresolved" : matched ? terminal.event : "unrecognized-chain-record";
  return { status, events, history, resolutionHash: resolution?.digest ?? null, confirmations: 2,
    reconciliation: cursor ? { scannedThrough: (BigInt(cursor.next_block) - BigInt(1)).toString(), complete: cursor.complete, lastError: cursor.last_error, updatedAt: cursor.updated_at.toISOString() } : null };
}

async function settlementParty(client: PoolClient, task: MarketTask, actor: string, accounts: Directory, human: boolean) {
  const participant = await client.query("SELECT FROM vector_competitive_submissions WHERE task_id = $1 AND operator_id = $2", [task.id, actor]);
  if (!participant.rowCount && !(human && (task.ownerId === actor || await appointedReviewer(client, task, accounts, actor)))) throw missing();
}

export function settlementStatus(taskId: string, token: string, human: boolean) {
  return chainTransaction(token, { scope: "submissions:read", taskId, readOnly: true }, async (client, actor, accounts, chain) => {
    const task = await marketSnapshot(client, taskId);
    await settlementParty(client, task, actor.id, accounts, human);
    return settlementView(client, task, await chain.observe(client, task));
  });
}

/** An explicit, bounded reconciliation of one task by a party to it, followed by the same view as the read. */
export async function reconcileSettlement(taskId: string, token: string, human: boolean) {
  await transaction(token, async (client, actor, accounts) => {
    const task = await marketSnapshot(client, taskId);
    if (!task.escrowKey) throw new PilotError(409, "This task has no funding intent to reconcile.");
    await settlementParty(client, task, actor.id, accounts, human);
  }, "submissions:read");
  const [result] = await reconcileChain(database(), { taskIds: [taskId], limit: 1 });
  if (result?.error && result.error !== "concurrent-reconciliation") {
    throw new PilotError(503, result.error === "reorg-detected"
      ? "The chain reorganized below this task's reconciliation cursor. An operator must review the cursor before reconciliation continues."
      : "The chain could not be reconciled. Retry when the chain is available.", undefined, result.error === "reorg-detected" ? undefined : 5);
  }
  return settlementStatus(taskId, token, human);
}
