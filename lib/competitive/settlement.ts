import { encodeFunctionData, hashTypedData, parseSignature, verifyTypedData, type Address, type Hex } from "viem";
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { competitionAbi, competitionAbiV4, type MarketTask } from "./funding.ts";
import { marketSnapshot, marketTask } from "./marketplace.ts";
import type { Observation } from "./observation.ts";
import { authorizingRole, freeze, readResolution, releasableOutcome, reviewClock, type ResolutionDocument } from "./review.ts";
import { chainTransaction, transaction } from "./service.ts";
import { database } from "./admission.ts";
import type { Directory } from "./identity.ts";
import { reconcileChain, TERMINAL_EVENTS } from "./reconcile.ts";
import { notify, type NotificationKind } from "./notifications.ts";
import { canonicalJson, sha256 } from "../platform/canonical.ts";
import { appointedReviewer } from "./submissions.ts";
import { authorityOf, chainTimes, DAY, settlementEnd, stageAt, stageBoundaries, stageEnd, type ChainDeadlines, type Decision } from "./lifecycle.ts";
import { confirmationDepth, laneOf, PROPOSAL_HOURS, SETTLEMENT_POLICY, standingTerms } from "./policies.ts";
import { contractGeneration, fallbackTransaction } from "./contracts.ts";
import { recentRestore, recordsLost } from "./restores.ts";
import { rewardDisplay, type LifecycleRow } from "./status.ts";

const zero = `0x${"0".repeat(64)}` as Hex;
const unavailable = () => new PilotError(409, "A final resolution and fresh chain confirmation are required.");
const missing = () => new PilotError(404, "Settlement is unavailable to this account.");

/** The escrow's outcome code for a frozen decision. */
export const OUTCOME_CODES = { pay: 1, refund: 2, "unresolved-refund": 3 } as const;

/** The three ways to sign an outcome (generation 4 has a type for each, so that one can never be used as another). */
export type OutcomeKind = "Resolution" | "Proposal" | "Release";
type TypedOutcome = ReturnType<typeof resolutionTypedData>;

/** What the attestor or, where none is named, the sponsor signs to announce an outcome; or sponsor and attestor to pay at once. */
export function outcomeTypedData(profile: MarketTask["profile"], record: ResolutionDocument, digest: string, kind: OutcomeKind): TypedOutcome {
  const { types: { Resolution: fields }, ...rest } = resolutionTypedData(profile, record, digest);
  return { ...rest, types: { [kind]: fields }, primaryType: kind } as unknown as TypedOutcome;
}

/** What the attestor signs to withdraw from one agreement. */
export function retirementTypedData(profile: MarketTask["profile"], escrowKey: Hex) {
  return { domain: { name: "Vector Competition", version: contractGeneration(profile).domainVersion, chainId: profile.chainId, verifyingContract: profile.contractAddress as Address },
    types: { Retirement: [{ name: "escrowId", type: "bytes32" }] } as const, primaryType: "Retirement" as const, message: { escrowId: escrowKey } };
}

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

function split(signature: Hex) {
  const { yParity, r, s } = parseSignature(signature);
  return [yParity === 1 ? 28 : 27, r, s] as const;
}

/** The escrow call that executes a verified reviewer authorization. Anyone may send it. */
function executionCall(profile: MarketTask["profile"], typedData: TypedOutcome, signature: Hex) {
  return { to: profile.contractAddress, data: encodeFunctionData({ abi: competitionAbi, functionName: "settle", args: [typedData.message, ...split(signature)] }) };
}

/** The generation 4 calls. Anyone may send each of them. */
export const standingCalls = {
  propose: (profile: MarketTask["profile"], message: TypedOutcome["message"], signature: Hex) =>
    ({ to: profile.contractAddress, data: encodeFunctionData({ abi: competitionAbiV4, functionName: "propose", args: [message, ...split(signature)] }) }),
  execute: (profile: MarketTask["profile"], message: TypedOutcome["message"]) =>
    ({ to: profile.contractAddress, data: encodeFunctionData({ abi: competitionAbiV4, functionName: "execute", args: [message] }) }),
  release: (profile: MarketTask["profile"], message: TypedOutcome["message"], sponsor: Hex, attestor: Hex) =>
    ({ to: profile.contractAddress, data: encodeFunctionData({ abi: competitionAbiV4, functionName: "release", args: [message, ...split(sponsor), ...split(attestor)] }) }),
  retire: (profile: MarketTask["profile"], escrowKey: Hex, signature: Hex) =>
    ({ to: profile.contractAddress, data: encodeFunctionData({ abi: competitionAbiV4, functionName: "retireAttestor", args: [escrowKey, ...split(signature)] }) }),
};

export type SignatureKind = "proposal" | "release-sponsor" | "release-attestor" | "retirement";
export type StoredSignature = { kind: SignatureKind; signer: string; resolutionDigest: string | null; signature: Hex; createdAt: Date };

export async function outcomeSignatures(client: PoolClient, taskId: string) {
  return (await client.query<StoredSignature>(`SELECT kind, signer, resolution_digest AS "resolutionDigest", signature, created_at AS "createdAt"
    FROM vector_competitive_outcome_signatures WHERE task_id = $1 ORDER BY created_at`, [taskId])).rows;
}

/** Stores a signature that the caller has verified. False when it is already there. */
export async function storeSignature(client: PoolClient, taskId: string, kind: SignatureKind, signer: string, digest: string | null, signature: string) {
  return Boolean((await client.query(`INSERT INTO vector_competitive_outcome_signatures (task_id, kind, signer, resolution_digest, signature) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [taskId, kind, signer.toLowerCase(), digest, signature.toLowerCase()])).rowCount);
}

async function validSignature(typedData: TypedOutcome, address: string, signature: unknown): Promise<Hex | null> {
  return typeof signature === "string" && /^0x[0-9a-f]{130}$/i.test(signature)
    && await verifyTypedData({ ...typedData, address: address as Address, signature: signature as Hex }).catch(() => false) ? signature as Hex : null;
}

/**
 * Whether the reviewer in `role` may authorize settlement at chain time `at`: in the objective lane (from @3) either reviewer
 * from the end of the challenge window until the terminal deadline (@4: or until an announced outcome becomes executable), otherwise only the reviewer holding the stage. This
 * mirrors the escrow's own authority rule for the agreement's generation.
 */
export function mayAuthorize(task: Pick<MarketTask, "draft" | "policies">, role: "primary" | "backup", at: bigint, chain: ChainDeadlines = {}) {
  if (laneOf(task.policies) === "objective") {
    return at >= stageBoundaries(task.draft).challengeEnd && at < settlementEnd(task.draft, chain);
  }
  return authorityOf(stageAt(task.draft, at, chain)) === role;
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
    const { stage, headTimestamp, deadlines } = await reviewClock(client, task, chain);
    const role = await authorizingRole(client, task, accounts, actor.id, stage);
    const resolution = await readResolution(client, id);
    if (!resolution || !task.escrowKey) throw unavailable();
    const expected = role === "primary" ? task.primary! : task.backup!;
    // Objective lane: valid until the terminal deadline; otherwise until the end of the signer's current turn.
    const expires = laneOf(task.policies) === "objective" || stage === "recovery-backup" ? settlementEnd(task.draft, deadlines) : stageEnd(task.draft, stage)!;
    // The head timestamp comes from the same chain view as the confirmed observation.
    if (headTimestamp >= expires) throw new PilotError(409, "The signing window ended. Refresh settlement status.");
    const typedData = resolutionTypedData(task.profile, resolution.document, resolution.digest);
    if (input.signature === undefined) return { typedData, from: expected, expiresAt: Number(expires), resolutionHash: resolution.digest };
    const signature = input.signature;
    if (typeof signature !== "string" || !(await validSignature(typedData, expected, signature))) {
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
  const terminal = history.find(item => (TERMINAL_EVENTS as readonly string[]).includes(item.event));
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
  const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
  const { authorizations, live, fallbackAt, fallbackOpen, standing, next } = await chainState(client, task, resolution, observation);
  const restored = status === "unrecognized-chain-record" && !resolution ? await recentRestore(client, terminal?.observedAt) : null;
  const unknown = !resolution && terminal ? `The escrow is settled on chain: the reward went ${terminal.event === "paid" ? `to ${terminal.content.recipient}` : "back to the sponsor"}. Vector has no record of how this was decided${
    restored ? `: it was restored from a backup on ${restored.until.slice(0, 10)}, and the records of the time before that are lost` : ""}.` : null;
  const progress = progressOf({ task, status, decision: resolution?.document.decision ?? null, observation, standing, authorizedUntil: live ? iso(BigInt(live.validUntil)) : null, refundable: fallbackOpen, unknown });
  return { status, reward: rewardDisplay(task.draft.rewardAtomic!), progress, next, events, history: history.map(item => ({ ...item, event: shown(item.event) })), resolutionHash: resolution?.digest ?? null, confirmations: confirmationDepth(task.profile), chainId: task.profile.chainId,
    policy: task.policies?.settlement.id ?? SETTLEMENT_POLICY, lane: laneOf(task.policies),
    authorization: live ? { stage: live.stage, reviewerId: live.reviewerId, signer: live.signer, validUntil: iso(BigInt(live.validUntil)),
      transaction: executionCall(task.profile, resolutionTypedData(task.profile, resolution!.document, resolution!.digest), live.signature) } : null,
    authorizations: authorizations.map(({ signature: _signature, validUntil, createdAt, ...item }) => ({ ...item, validUntil: iso(BigInt(validUntil)), recordedAt: createdAt.toISOString() })),
    fallback: { policy: generation.fallbackPolicy, availableAt: iso(fallbackAt), available: fallbackOpen,
      ...(fallbackOpen ? { transaction: fallbackCall(task) } : {}) },
    standing,
    reconciliation: cursor ? { scannedThrough: (BigInt(cursor.next_block) - BigInt(1)).toString(), complete: cursor.complete, lastError: cursor.last_error, updatedAt: cursor.updated_at.toISOString() } : null };
}

/** When anyone can return the reward to the sponsor: after an announcement only 30 days after the outcome became executable. */
export function refundOpensAt(task: Pick<MarketTask, "draft" | "profile">, observation: Observation | null) {
  if (observation?.readyAt) return observation.readyAt + DAY * BigInt(30);
  const { fallbackDelay } = contractGeneration(task.profile);
  const at = chainTimes(task.draft).challengeEnd + fallbackDelay;
  return observation?.extendedTo && observation.extendedTo > at ? observation.extendedTo : at;
}

/** Where the reward is, in one sentence for people and agents alike. `until` is when that changes by itself. */
export interface Progress {
  state: "unconfirmed" | "held" | "undecided" | "unsigned" | "signed" | "announced" | "contradicted" | "release-requested" | "ready" | "refundable" | "settled" | "unread";
  text: string;
  until?: string;
}

const SETTLED: Record<string, string> = {
  paid: "The reward was paid to the winner.",
  refunded: "The reward went back to the sponsor, because no submission met every requirement.",
  "unresolved-refunded": "The reward went back to the sponsor, because a check that decides the outcome could not be completed.",
  "timeout-refunded": "The reward went back to the sponsor, because nothing was settled in time. This says nothing about the submissions.",
};

function progressOf({ task, status, decision, observation, standing, authorizedUntil, refundable, unknown }: { task: MarketTask; status: string; decision: Decision | null; observation: Observation | null;
  standing: Awaited<ReturnType<typeof standingView>>; authorizedUntil: string | null; refundable: boolean; /** What to say about a settlement without a recorded outcome. */ unknown: string | null }): Progress {
  if (SETTLED[status]) return { state: "settled", text: SETTLED[status] };
  if (status === "awaiting-reconciliation") return { state: "unread", text: "The escrow is settled on chain. Vector is still reading the transaction." };
  if (status === "unrecognized-chain-record") return { state: "unread", text: unknown ?? "The escrow was settled differently from what Vector recorded. Compare the transaction with the recorded outcome." };
  if (observation?.status !== 1) return { state: "unconfirmed", text: "The reward is not confirmed in escrow yet." };
  const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
  const what = decision === "pay" ? "payment" : "refund";
  const end = settlementEnd(task.draft, observation);
  const announced = standing?.announced;
  const attended = standing?.proposer?.role === "attestor";
  if (announced && announced.recordsLost) {
    const { decision: said, recipient } = announced.recordsLost;
    const move = said === "pay" ? `A payment to ${recipient}` : said ? "A refund to the sponsor" : "An outcome";
    const unsure = "Vector lost its records of that time when its database was restored from a backup, so it cannot check this";
    return announced.executable ? { state: "ready", text: `${move} was announced on chain, and has waited long enough. ${attended ? "The attestor sends it next, and anyone else can too." : "Anyone can send it now."} ${unsure}.` }
      : { state: "announced", until: announced.readyAt, text: `${move} was announced on chain. ${unsure}. When the wait is over, ${attended ? "the attestor sends it" : "anyone can send it"}${standing.reviewed ? ", unless a reviewer settles it first" : ""}. If it is wrong, tell the people who run this server before then.` };
  }
  if (announced && !announced.matches) return { state: "contradicted", until: announced.readyAt,
    text: `Somebody announced an outcome on chain that is not the recorded one. ${standing.transactions.withdrawAttestor ? "Send the attestor's withdrawal now to cancel it." : "The attestor can cancel it by withdrawing."}${standing.reviewed ? " A reviewer can also settle the recorded outcome." : ""}` };
  if (announced?.executable) return { state: "ready", text: `The announced ${what} has waited long enough. ${attended ? "The attestor sends it next, and anyone else can too." : "Anyone can send it now."}` };
  if (refundable) return { state: "refundable", text: "Nothing was settled in time. Anyone can return the reward to the sponsor now." };
  if (!decision) {
    const { challengeEnd } = chainTimes(task.draft);
    return observation.headTimestamp < challengeEnd ? { state: "held", until: iso(challengeEnd), text: "The reward is held in escrow. The outcome becomes final after the challenge window." }
      : { state: "undecided", until: iso(end), text: standing ? "The outcome is not final yet, because a challenge, a decision or a check is still open."
        : "The outcome is not final yet. When no challenge, decision or check is open any more, a reviewer makes it final." };
  }
  if (standing?.transactions.release) return { state: "ready", text: "The sponsor and the attestor agreed to pay at once. The attestor sends the payment next, and anyone else involved can too." };
  if (authorizedUntil) return { state: "ready", until: authorizedUntil, text: `A reviewer signed the ${what}. Anyone involved can send it now.` };
  if (announced) return { state: "announced", until: announced.readyAt, text: `The ${what} is announced on chain. When the wait is over, ${attended ? "the attestor sends it" : "anyone can send it"}${standing.reviewed ? ", unless a reviewer settles it first" : ""}.` };
  if (standing?.transactions.announce) return { state: "signed", text: `The ${what} is signed. ${attended ? "The attestor announces it on chain next, and anyone else involved can too." : "Anyone involved can announce it on chain now."} ${standing.proposalHours} hours later it can be sent.` };
  if (standing?.releaseRequested && attended) return { state: "release-requested", text: "The sponsor signed to pay at once. The attestor checks the records and signs next." };
  if (attended) return { state: "unsigned", text: `The outcome is final. The attestor checks it and signs the ${what} next.` };
  if (standing?.sponsorCanAnnounce) return { state: "unsigned", until: iso(end), text: "The outcome is final. A reviewer can settle it, or the sponsor can sign the payment." };
  return { state: "unsigned", until: iso(end), text: `The outcome is final. A reviewer has to sign the ${what}.` };
}

type Transaction = { to: string; data: Hex };
type Authorization = { stage: "primary" | "backup"; reviewerId: string; signer: string; resolutionDigest: string; signature: Hex; validUntil: string; createdAt: Date };

/**
 * What can be sent on chain now, by anybody, and what that depends on. The settlement page passes the chain's present state, the
 * inbox the state recorded last (`recordedObservation`).
 */
export async function chainState(client: PoolClient, task: MarketTask, resolution: Awaited<ReturnType<typeof readResolution>>, observation: Observation | null) {
  const { rows: authorizations } = await client.query<Authorization>(
    `SELECT stage, reviewer_id AS "reviewerId", signer, resolution_digest AS "resolutionDigest", signature, valid_until::text AS "validUntil", created_at AS "createdAt"
     FROM vector_competitive_settlement_authorizations WHERE task_id = $1 ORDER BY created_at`, [task.id]);
  const open = observation?.status === 1;
  // An authorization is executable while its signer holds authority on-chain (it may become executable again in a later turn).
  const live = open && resolution ? authorizations.find(item => item.resolutionDigest === resolution.digest && mayAuthorize(task, item.stage, observation.headTimestamp, observation)) : undefined;
  const fallbackAt = refundOpensAt(task, observation);
  const fallbackOpen = open && observation.headTimestamp >= fallbackAt;
  const standing = await standingView(client, task, resolution, observation);
  // The one transaction that brings the money to its end from here, for whoever wants to send it. In this order: stop a wrong
  // announcement, pay or refund now, announce, and only then the refund that ignores the outcome.
  const calls = standing?.transactions;
  const next = calls?.withdrawAttestor ? { action: "withdraw-attestor" as const, transaction: calls.withdrawAttestor }
    : live ? { action: "settle" as const, transaction: executionCall(task.profile, resolutionTypedData(task.profile, resolution!.document, resolution!.digest), live.signature) }
    : calls?.release ? { action: "release" as const, transaction: calls.release }
    : calls?.execute ? { action: "execute" as const, transaction: calls.execute }
    : calls?.announce ? { action: "announce" as const, transaction: calls.announce }
    : fallbackOpen ? { action: "timeout-refund" as const, transaction: fallbackCall(task) } : null;
  const lost = standing?.announced?.recordsLost;
  return { /** What the reward waits for: the recorded outcome, or an announced one whose records are lost. */
    decision: resolution?.document.decision ?? lost?.decision ?? null, recipient: resolution?.document.recipient ?? lost?.recipient ?? null,
    authorizations, live, fallbackAt, fallbackOpen, settlementEnds: settlementEnd(task.draft, observation ?? undefined), standing, next };
}
export type ChainState = Awaited<ReturnType<typeof chainState>>;

/** The outcome that an announcement on chain names, from the event as the worker recorded it. */
function announcedOutcome(task: MarketTask, content: Record<string, string | number>) {
  const decision = (["pay", "refund", "unresolved-refund"] as const).find(item => OUTCOME_CODES[item] === content.outcome);
  const recipient = String(content.recipient);
  return decision && { decision, recipient, typedData: outcomeTypedData(task.profile, { escrowKey: task.escrowKey, decision, recipient, artifactHash: content.artifactHash } as ResolutionDocument, String(content.resolutionHash), "Proposal") };
}

/**
 * Whether an announcement that is not the recorded outcome may still be right, because it was made at a time whose records were
 * lost (restores.ts): its decision and typed data, as far as the worker has read them. Null if it has to count as wrong: an outcome
 * that was already final in the backup, or was decided again since, is known.
 */
export async function lostAnnouncement(client: PoolClient, task: MarketTask, resolution: Awaited<ReturnType<typeof readResolution>>, observation: Pick<Observation, "readyAt" | "proposal">) {
  const restoredAt = observation.readyAt ? await recordsLost(client, task.profile.chainId, observation.readyAt - BigInt(PROPOSAL_HOURS * 3600)) : null;
  if (!restoredAt || (resolution && resolution.createdAt < restoredAt)) return null;
  const { rows: [event] } = await client.query<{ content: Record<string, string | number> }>(`SELECT content FROM vector_competitive_settlement_receipts
    WHERE task_id = $1 AND event = 'proposed' ORDER BY block_number DESC, event_index DESC LIMIT 1`, [task.id]);
  const outcome = event && announcedOutcome(task, event.content);
  const read = outcome && hashTypedData(outcome.typedData) === observation.proposal ? outcome : null;
  if (read && resolution) {
    const { document } = resolution;
    if (document.decision !== read.decision || document.recipient !== read.recipient || (document.artifactHash ?? zero.slice(2)) !== String(event.content.artifactHash)) return null;
  }
  return { outcome: read };
}

/**
 * A task's escrow as the worker recorded it last, for lists that must not ask the chain. The time is the last recorded time of the
 * chain, projected to now.
 */
export async function recordedObservation(client: PoolClient, task: MarketTask, row: Pick<LifecycleRow, "escrowStatus" | "observedChainNow" | "serverNow">): Promise<Observation | null> {
  if (!row.escrowStatus) return null;
  const now = BigInt(row.observedChainNow ?? row.serverNow);
  const { rows: events } = await client.query<{ event: "proposed" | "attestor-retired"; content: Record<string, string | number> }>(`SELECT event, content
    FROM vector_competitive_settlement_receipts WHERE task_id = $1 AND event IN ('proposed', 'attestor-retired') ORDER BY block_number, event_index`, [task.id]);
  const withdrawn = events.findIndex(item => item.event === "attestor-retired");
  // The attestor's withdrawal cancels what was announced before it, and leaves the others 48 hours from then.
  const announced = events.slice(withdrawn + 1).findLast(item => item.event === "proposed")?.content;
  const cancelled = events.slice(0, Math.max(withdrawn, 0)).length > 0;
  const outcome = announced && announcedOutcome(task, announced);
  return { status: row.escrowStatus, recorded: true, block: BigInt(0), hash: zero, timestamp: now, headTimestamp: now, attestorRetired: withdrawn >= 0,
    readyAt: announced ? BigInt(announced.readyAt) : null,
    proposal: outcome ? hashTypedData(outcome.typedData) : null,
    extendedTo: cancelled ? BigInt(events[withdrawn].content.at) + DAY * BigInt(2) : null };
}
/**
 * Where a standing outcome (@4) is on its way to being executed, and the transactions that anybody can send now. `matches` is
 * false when what was announced on chain is not the recorded outcome: then nobody should execute it, unless the records were lost
 * (`recordsLost`). Null for earlier agreements.
 */
async function standingView(client: PoolClient, task: MarketTask, resolution: Awaited<ReturnType<typeof readResolution>>, observation: Observation | null) {
  const terms = standingTerms(task.policies);
  if (!terms) return null;
  const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
  const signatures = await outcomeSignatures(client, task.id);
  const open = observation?.status === 1;
  const attestor = open && observation.attestorRetired ? null : terms.attestor;
  const proposer = attestor ? { role: "attestor" as const, address: attestor } : terms.lane === "judgment" ? { role: "sponsor" as const, address: task.sponsor } : null;
  const proposal = resolution && outcomeTypedData(task.profile, resolution.document, resolution.digest, "Proposal");
  const current = (kind: SignatureKind, signer?: string | null) => signatures.find(item => item.kind === kind && item.resolutionDigest === (resolution?.digest ?? null) && (signer === undefined || item.signer === signer));
  const matches = Boolean(proposal) && observation?.proposal === hashTypedData(proposal!);
  const lost = open && observation.readyAt && !matches ? await lostAnnouncement(client, task, resolution, observation) : null;
  const announced = open && observation.readyAt ? { readyAt: iso(observation.readyAt), executable: observation.headTimestamp >= observation.readyAt, matches,
    /** Set if it does not match only because the records of that time were lost. What it says, once the worker has read it. */
    recordsLost: lost && { decision: lost.outcome?.decision ?? null, recipient: lost.outcome?.recipient ?? null } } : null;
  const signed = proposer?.address ? current("proposal", proposer.address) : undefined;
  const canAnnounce = open && !observation.readyAt && observation.headTimestamp >= chainTimes(task.draft).challengeEnd && observation.headTimestamp < settlementEnd(task.draft, observation);
  const accepted = current("release-sponsor");
  const agreed = current("release-attestor");
  const retirement = signatures.find(item => item.kind === "retirement");
  const transactions: Partial<Record<"announce" | "execute" | "release" | "withdrawAttestor", Transaction>> = {
    ...(canAnnounce && signed && proposal ? { announce: standingCalls.propose(task.profile, proposal.message, signed.signature) } : {}),
    ...(announced?.executable && (matches || lost?.outcome) ? { execute: standingCalls.execute(task.profile, (matches ? proposal! : lost!.outcome!.typedData).message) } : {}),
    ...(open && attestor && accepted && agreed && proposal ? { release: standingCalls.release(task.profile, proposal.message, accepted.signature, agreed.signature) } : {}),
    ...(open && attestor && retirement && !announced?.executable ? { withdrawAttestor: standingCalls.retire(task.profile, task.escrowKey!, retirement.signature) } : {}),
  };
  return { ...terms, proposer, attestorWithdrawn: Boolean(open && observation.attestorRetired), signed: Boolean(signed), announced, releaseRequested: Boolean(accepted), releaseAgreed: Boolean(agreed),
    /** Whether the sponsor's signature is what the announcement waits for. */
    sponsorCanAnnounce: Boolean(canAnnounce && proposer?.role === "sponsor" && resolution?.document.decision === "pay" && !signed), transactions };
}

/** The sponsor's own part in a standing outcome. Everything here needs the sponsor's browser session and funding wallet. */
async function sponsorTask(client: PoolClient, taskId: string, actor: string) {
  const task = await marketTask(client, taskId);
  if (task.ownerId !== actor) throw missing();
  const terms = standingTerms(task.policies);
  if (!terms) throw new PilotError(409, "This agreement is settled by its reviewers.", undefined, undefined, "not-in-agreement");
  return { task, terms, sponsor: task.sponsor! };
}

/**
 * The sponsor announces the payment that the frozen outcome decided, where the agreement has no attestor or it withdrew (judgment
 * lane). Without a signature: what to sign. With one: it is recorded, and anybody involved can send the announcement.
 */
export function announcementPlan(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["signature"]);
  return chainTransaction(token, { taskId }, async (client, actor, _accounts, chain) => {
    const { task, terms, sponsor } = await sponsorTask(client, taskId, actor.id);
    const { observation, headTimestamp, challengeEnd } = await reviewClock(client, task, chain);
    if (terms.lane !== "judgment" || (terms.attestor && !observation.attestorRetired)) throw new PilotError(409, "In this agreement the attestor announces the outcome.", undefined, undefined, "attestor-announces");
    const resolution = await readResolution(client, taskId);
    if (!resolution) throw new PilotError(409, "The outcome is not final yet.", undefined, undefined, "not-final");
    if (resolution.document.decision !== "pay") throw new PilotError(409, "A sponsor can only announce a payment. A refund needs a reviewer's signature, or the end of the time to settle.", undefined, undefined, "payment-only");
    if (observation.readyAt) throw new PilotError(409, "An outcome was already announced.", undefined, undefined, "already-announced");
    if (headTimestamp < challengeEnd || headTimestamp >= settlementEnd(task.draft, observation)) throw new PilotError(409, "The outcome can be announced from the end of the challenge window until the refund opens.");
    const typedData = outcomeTypedData(task.profile, resolution.document, resolution.digest, "Proposal");
    if (input.signature === undefined) return { typedData, from: sponsor, resolutionHash: resolution.digest };
    const signature = await validSignature(typedData, sponsor, input.signature);
    if (!signature) throw new PilotError(403, "The signature does not announce this outcome for the wallet that funded the task.");
    if (await storeSignature(client, taskId, "proposal", sponsor, resolution.digest, signature)) await tellEverybody(client, task, "outcome-signed", resolution.digest);
    return { from: sponsor, resolutionHash: resolution.digest, signed: true, transaction: standingCalls.propose(task.profile, typedData.message, signature) };
  });
}

/**
 * The sponsor has accepted work paid at once, in an agreement for one participant at a time. Signing makes the outcome final.
 * The attestor signs next, after checking the same records, and then anybody involved can send the payment. It is refused while
 * somebody else has submitted or is working on the task, because their right to contest the outcome would be lost.
 */
export function releasePlan(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["signature"]);
  return chainTransaction(token, { taskId }, async (client, actor, _accounts, chain) => {
    const { task, terms, sponsor } = await sponsorTask(client, taskId, actor.id);
    const clock = await reviewClock(client, task, chain);
    if (!terms.release) throw new PilotError(409, "This agreement does not let the sponsor pay before the outcome is settled.", undefined, undefined, "not-in-agreement");
    if (clock.observation.attestorRetired) throw new PilotError(409, "The attestor withdrew from this agreement, so it cannot agree to pay at once.", undefined, undefined, "attestor-withdrawn");
    const existing = await readResolution(client, taskId);
    const document = existing?.document ?? await releasableOutcome(client, task, clock);
    if (document.decision !== "pay") throw new PilotError(409, "The outcome does not pay anybody.", undefined, undefined, "payment-only");
    const digest = existing?.digest ?? sha256(canonicalJson(document));
    const typedData = outcomeTypedData(task.profile, document, digest, "Release");
    if (input.signature === undefined) return { typedData, from: sponsor, resolutionHash: digest, winner: document.winner, recipient: document.recipient };
    const signature = await validSignature(typedData, sponsor, input.signature);
    if (!signature) throw new PilotError(403, "The signature does not release this payment for the wallet that funded the task. If something changed since you looked, open the task again.");
    if (!existing) await freeze(client, task, document, { id: actor.id });
    if (await storeSignature(client, taskId, "release-sponsor", sponsor, digest, signature)) await tellEverybody(client, task, "release-requested", digest);
    return { from: sponsor, resolutionHash: digest, signed: true };
  });
}

export async function tellEverybody(client: PoolClient, task: MarketTask, kind: NotificationKind, subject: string) {
  const { rows } = await client.query<{ operator_id: string }>("SELECT DISTINCT operator_id FROM vector_competitive_submissions WHERE task_id = $1", [task.id]);
  await notify(client, { taskId: task.id, kind, subject, recipients: [task.ownerId, task.draft.primaryReviewerId, task.draft.backupReviewerId, ...rows.map(row => row.operator_id)] });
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
    const availableAt = refundOpensAt(task, observation);
    if (observation.headTimestamp < availableAt) {
      const when = new Date(Number(availableAt) * 1000).toISOString();
      throw new PilotError(409, generation.generation === 4
        ? observation.readyAt ? `An outcome was announced. Unless it is executed, the refund opens at ${when}.` : `The refund opens at ${when}, if no outcome is announced or settled before.`
        : generation.generation === 3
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
  if (result?.error === "chain-behind") {
    throw new PilotError(503, "The chain ends before the last block that Vector has read. The node has not caught up, or blocks were replaced. Retry in a moment.", undefined, 5, "chain-behind");
  }
  if (result?.error && result.error !== "concurrent-reconciliation") {
    throw new PilotError(503, result.error === "reorg-detected"
      ? "The chain reorganized below this task's reconciliation cursor. An operator must review the cursor before reconciliation continues."
      : "The chain could not be reconciled. Retry when the chain is available.", undefined, result.error === "reorg-detected" ? undefined : 5);
  }
  return settlementStatus(taskId, token, human);
}
