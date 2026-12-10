import { encodeFunctionData, parseSignature, verifyTypedData, type Address, type Hex } from "viem";
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { competitionAbi, type MarketTask } from "./funding.ts";
import { marketSnapshot, marketTask } from "./marketplace.ts";
import type { Observation } from "./observation.ts";
import { authorizingRole, readResolution, reviewClock, type ResolutionDocument } from "./review.ts";
import { chainTransaction, transaction } from "./service.ts";
import { database } from "./admission.ts";
import type { Directory } from "./identity.ts";
import { reconcileChain } from "./reconcile.ts";
import { notify } from "./notifications.ts";
import { appointedReviewer } from "./submissions.ts";
import { authorityOf, chainTimes, stageAt, stageBoundaries, stageEnd } from "./lifecycle.ts";
import { confirmationDepth, laneOf, SETTLEMENT_POLICY } from "./policies.ts";
import { contractGeneration, fallbackTransaction } from "./contracts.ts";

const zero = `0x${"0".repeat(64)}` as Hex;
const unavailable = () => new PilotError(409, "A final resolution and fresh chain confirmation are required.");
const missing = () => new PilotError(404, "Settlement is unavailable to this account.");

/** The escrow's outcome code for a frozen decision. */
export const OUTCOME_CODES = { pay: 1, refund: 2, "unresolved-refund": 3 } as const;

export function resolutionTypedData(profile: MarketTask["profile"], record: ResolutionDocument, digest: string) {
  return {
    domain: { name: "Vector Competition", version: contractGeneration(profile).domainVersion, chainId: profile.chainId, verifyingContract: profile.contractAddress as Address },
    types: { Resolution: [
      { name: "escrowId", type: "bytes32" }, { name: "resolutionHash", type: "bytes32" }, { name: "artifactHash", type: "bytes32" },
      { name: "recipient", type: "address" }, { name: "outcome", type: "uint8" },
    ] } as const,
    primaryType: "Resolution" as const,
    message: { escrowId: record.escrowKey as Hex, resolutionHash: `0x${digest}` as Hex,
      artifactHash: record.artifactHash ? `0x${record.artifactHash}` as Hex : zero, recipient: record.recipient as Address, outcome: OUTCOME_CODES[record.decision] },
  };
}

/** The escrow call that executes a verified reviewer authorization. Anyone may send it. */
function executionCall(profile: MarketTask["profile"], typedData: ReturnType<typeof resolutionTypedData>, signature: Hex) {
  const parsed = parseSignature(signature);
  const v = parsed.yParity === 1 ? 28 : 27;
  return { to: profile.contractAddress, data: encodeFunctionData({ abi: competitionAbi, functionName: "settle", args: [typedData.message, v, parsed.r, parsed.s] }) };
}

/**
 * Whether the reviewer in `role` may authorize settlement at chain time `at`: in the objective lane (@3) either reviewer
 * from the end of the challenge window until the terminal deadline, otherwise only the reviewer holding the stage. This
 * mirrors the escrow's own authority rule for the agreement's generation.
 */
export function mayAuthorize(task: Pick<MarketTask, "draft" | "policies">, role: "primary" | "backup", at: bigint) {
  if (laneOf(task.policies) === "objective") {
    const { challengeEnd, terminalEnd } = stageBoundaries(task.draft);
    return at >= challengeEnd && at < terminalEnd;
  }
  return authorityOf(stageAt(task.draft, at)) === role;
}

/**
 * Without a signature: the typed data for the reviewer to sign. With one: the signature is verified against that reviewer's
 * committed wallet and recorded as the role's authorization, which any party to the task can then execute (see
 * `authorization` in the settlement status). Policy reviewer-signature@1: the reviewer holding the stage. Policy
 * reviewer-authorization-lanes@1: either reviewer in the objective lane; the reviewer holding the stage, including the
 * recovery turns, in the judgment lane. A signature stays executable whenever its signer holds authority again.
 */
export function settlementPlan(id: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["signature"]);
  return chainTransaction(token, { taskId: id }, async (client, actor, accounts, chain) => {
    const task = await marketTask(client, id);
    const { stage, headTimestamp } = await reviewClock(client, task, chain);
    const role = await authorizingRole(client, task, accounts, actor.id, stage);
    const resolution = await readResolution(client, id);
    if (!resolution || !task.escrowKey) throw unavailable();
    const expected = role === "primary" ? task.primary! : task.backup!;
    // Objective lane: valid until the terminal deadline; otherwise until the end of the signer's current turn.
    const expires = laneOf(task.policies) === "objective" ? stageBoundaries(task.draft).terminalEnd : stageEnd(task.draft, stage)!;
    // The head timestamp comes from the same chain view as the confirmed observation.
    if (headTimestamp >= expires) throw new PilotError(409, "The signing window ended. Refresh settlement status.");
    const typedData = resolutionTypedData(task.profile, resolution.document, resolution.digest);
    if (input.signature === undefined) return { typedData, from: expected, expiresAt: Number(expires), resolutionHash: resolution.digest };
    const signature = input.signature;
    if (typeof signature !== "string" || !/^0x[0-9a-f]{130}$/i.test(signature)
      || !(await verifyTypedData({ ...typedData, address: expected, signature: signature as Hex }).catch(() => false))) {
      throw new PilotError(403, "The signature does not authorize this frozen resolution for the active reviewer wallet.");
    }
    // The `stage` column records the signing role. A role signs one frozen resolution; signing it again in a later turn
    // produces the same authorization, so the first record is kept.
    await client.query(`INSERT INTO vector_competitive_settlement_authorizations (task_id, stage, reviewer_id, signer, resolution_digest, signature, valid_until)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [id, role, actor.id, expected.toLowerCase(), resolution.digest, signature.toLowerCase(), expires.toString()]);
    const { rows: operators } = await client.query<{ operator_id: string }>("SELECT operator_id FROM vector_competitive_submissions WHERE task_id = $1", [id]);
    await notify(client, { taskId: id, kind: "settlement-authorized", subject: role, recipients: [task.ownerId, ...operators.map(item => item.operator_id)],
      detail: { stage: role, decision: resolution.document.decision, validUntil: new Date(Number(expires) * 1000).toISOString() } });
    return { from: expected, expiresAt: Number(expires), resolutionHash: resolution.digest, authorized: true,
      transaction: executionCall(task.profile, typedData, signature as Hex) };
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
  // Receipts store the contract's status-4 event as "unresolved". It is shown by its meaning: for generations 2 and 3 the
  // timeout refund, for generation 1 the 30-day unadjudicated recovery. Both return the reward to the sponsor.
  const generation = contractGeneration(task.profile);
  const shown = (event: string) => event === "unresolved" && generation.generation >= 2 ? "timeout-refunded" : event;
  const present = <T extends { event: string; observedAt: Date }>({ observedAt: _observedAt, ...item }: T) => ({ ...item, event: shown(item.event) });
  const events = [funded, terminal].filter((item): item is NonNullable<typeof item> => Boolean(item)).map(present);
  const expected = resolution && resolutionTypedData(task.profile, resolution.document, resolution.digest).message;
  const evidence = terminal?.content;
  const matched = expected && evidence && evidence.resolutionHash === expected.resolutionHash.slice(2)
    && evidence.artifactHash === expected.artifactHash.slice(2) && evidence.recipient === expected.recipient
    && terminal!.event === ([null, "paid", "refunded", "unresolved-refunded"] as const)[expected.outcome];
  // The receipt event for status 4 is stored as "unresolved"; it is the timeout refund (no eligibility ruling).
  const label = [null, null, "paid", "refunded", "unresolved", "unresolved-refunded"][observation?.status ?? 0];
  const status = !observation?.status ? "awaiting-confirmation" : observation.status === 1 ? "confirmed"
    : !terminal ? "awaiting-reconciliation" : terminal.event !== label ? "unrecognized-chain-record"
      : terminal.event === "unresolved" ? "timeout-refunded" : matched ? terminal.event : "unrecognized-chain-record";
  const open = observation?.status === 1;
  const { rows: authorizations } = await client.query<{ stage: "primary" | "backup"; reviewerId: string; signer: string; resolutionDigest: string; signature: Hex; validUntil: string; createdAt: Date }>(
    `SELECT stage, reviewer_id AS "reviewerId", signer, resolution_digest AS "resolutionDigest", signature, valid_until::text AS "validUntil", created_at AS "createdAt"
     FROM vector_competitive_settlement_authorizations WHERE task_id = $1 ORDER BY created_at`, [task.id]);
  const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
  // An authorization is executable while its signer holds authority on-chain (it may become executable again in a later turn).
  const live = open && resolution ? authorizations.find(item => item.resolutionDigest === resolution.digest && observation && mayAuthorize(task, item.stage, observation.headTimestamp)) : undefined;
  const fallbackAt = chainTimes(task.draft).challengeEnd + generation.fallbackDelay;
  const fallbackOpen = open && observation!.headTimestamp >= fallbackAt;
  return { status, events, history: history.map(item => ({ ...item, event: shown(item.event) })), resolutionHash: resolution?.digest ?? null, confirmations: confirmationDepth(task.profile), chainId: task.profile.chainId,
    policy: task.policies?.settlement.id ?? SETTLEMENT_POLICY, lane: laneOf(task.policies),
    authorization: live ? { stage: live.stage, reviewerId: live.reviewerId, signer: live.signer, validUntil: iso(BigInt(live.validUntil)),
      transaction: executionCall(task.profile, resolutionTypedData(task.profile, resolution!.document, resolution!.digest), live.signature) } : null,
    authorizations: authorizations.map(({ signature: _signature, validUntil, createdAt, ...item }) => ({ ...item, validUntil: iso(BigInt(validUntil)), recordedAt: createdAt.toISOString() })),
    fallback: { policy: generation.fallbackPolicy, availableAt: iso(fallbackAt), available: fallbackOpen,
      ...(fallbackOpen ? { transaction: fallbackCall(task) } : {}) },
    reconciliation: cursor ? { scannedThrough: (BigInt(cursor.next_block) - BigInt(1)).toString(), complete: cursor.complete, lastError: cursor.last_error, updatedAt: cursor.updated_at.toISOString() } : null };
}

function fallbackCall(task: MarketTask) {
  return fallbackTransaction(task.profile, task.escrowKey as Hex);
}

/**
 * Policy sponsor-refund-after-reviewer-timeout@1: the refund transaction, once both reviewer windows have ended on-chain
 * without settlement. Any party may send it; the escrow pays only the sponsor, only once.
 */
export function fallbackPlan(taskId: string, token: string, human: boolean) {
  return chainTransaction(token, { scope: "submissions:read", taskId, readOnly: true }, async (client, actor, accounts, chain) => {
    const task = await marketSnapshot(client, taskId);
    await settlementParty(client, task, actor.id, accounts, human);
    const observation = await chain.observe(client, task);
    if (!observation || observation.status === 0) throw new PilotError(409, "The task has no confirmed funded escrow.");
    if (observation.status !== 1) throw new PilotError(409, "The escrow is already settled.", undefined, undefined, "already-settled");
    const generation = contractGeneration(task.profile);
    const availableAt = chainTimes(task.draft).challengeEnd + generation.fallbackDelay;
    if (observation.headTimestamp < availableAt) {
      const when = new Date(Number(availableAt) * 1000).toISOString();
      throw new PilotError(409, generation.generation === 3
        ? `The authorization-timeout refund opens at ${when}, when the recovery period ends.`
        : generation.generation === 2
        ? `The reviewer-timeout refund opens at ${when}, when the backup reviewer's window ends.`
        : `This agreement was committed under escrow generation 1. Its unadjudicated recovery opens at ${when}, 30 days after the backup reviewer's window.`,
      undefined, undefined, "fallback-not-available");
    }
    return { policy: generation.fallbackPolicy, availableAt: new Date(Number(availableAt) * 1000).toISOString(), recipient: task.sponsor, transaction: fallbackCall(task) };
  });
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
