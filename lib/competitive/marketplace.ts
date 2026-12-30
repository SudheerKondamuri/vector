import { materialList, repositoryShape, type Material } from "../work/records.ts";
import { randomUUID } from "node:crypto";
import { encodeFunctionData, erc20Abi, type Address } from "viem";
import type { PoolClient } from "pg";
import { authorize, hasReviewerGrant, type Directory } from "./identity.ts";
import { PilotError, unavailable } from "../platform/errors.ts";
import { known } from "../platform/report.ts";
import { entryState, type EntryState } from "./revisions.ts";
import { laneOf, participationLimits, registeredProfile, type Participation } from "./policies.ts";
import { chainTimes, competitionAbi, competitionAbiV3, competitionAbiV4, competitionRpc, fundingKey, fundingRecord, LANE_CODES, marketColumns, settlementEnabled, marketTables, type MarketTask, ZERO_ADDRESS } from "./funding.ts";
import { contractGeneration } from "./contracts.ts";
import { chainTransaction, transaction, type TaskChain } from "./service.ts";
import { chainAdmission, database } from "./admission.ts";
import { inspectTasks, settleObservations, type ChainView, type Observation } from "./observation.ts";
import { stageSchedule } from "./lifecycle.ts";
import { cursorStart } from "./reconcile.ts";
import { lifecycleColumns, lifecycleOf, lifecycleRow, rewardDisplay, type LifecycleRow } from "./status.ts";
import { linkedWallet, noWallet, requireWallet } from "./wallet.ts";
import { testFunds } from "./network.ts";
import { DELIVERABLE_FORMATS, PARTICIPATION_MODES, type DeliverableFormat, type ParticipationMode } from "./types.ts";
import { ownProposal, type Proposal } from "./proposals.ts";

export type Reservation = { id: string; taskId: string; payoutAddress: Address; createdAt: Date; expiresAt: Date; state: string };
export const reservationColumns = `id, task_id AS "taskId", payout_address AS "payoutAddress", created_at AS "createdAt", expires_at AS "expiresAt",
  CASE WHEN state = 'active' AND expires_at <= clock_timestamp() THEN 'expired' ELSE state END AS state`;
const notFound = () => new PilotError(404, "Competitive task not found.");

/** Locks the task row for operations that write task-scoped records. */
export async function marketTask(client: PoolClient, id: string) {
  const { rows: [task] } = await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = $1 FOR UPDATE OF t`, [id]);
  if (!task || task.state !== "committed") throw notFound();
  // Refresh the funding columns in a new READ COMMITTED snapshot after acquiring the task lock.
  return (await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = $1`, [id])).rows[0];
}

/** Reads a committed task without locking it, for operations that only read. */
export async function marketSnapshot(client: PoolClient, id: string, /** Also finds what this sponsor withdrew before anybody could take part. */ sponsorId?: string) {
  const { rows: [task] } = await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = $1`, [id]);
  if (!task || (task.state !== "committed" && task.ownerId !== sponsorId)) throw notFound();
  return task;
}

export function participantConflict(task: MarketTask, id: string) {
  return [task.ownerId, task.draft.primaryReviewerId, task.draft.backupReviewerId].includes(id);
}

type FundingChain = { sponsor: Address | null; allowance: bigint; tokens: bigint; ether: bigint; headTimestamp: bigint; head: bigint };

async function prepareFunding(task: MarketTask, _observation: Observation | null, context: { actor: { id: string }; view: () => Promise<ChainView> }): Promise<FundingChain> {
  const sponsor = fundingRecord(task)?.sponsor ?? await linkedWallet(database(), context.actor.id);
  if (!sponsor || task.ownerId !== context.actor.id) return { sponsor, allowance: BigInt(0), tokens: BigInt(0), ether: BigInt(0), headTimestamp: BigInt(0), head: BigInt(0) };
  try {
    const view = await context.view();
    const token = { address: task.profile.tokenAddress as Address, abi: erc20Abi };
    const [allowance, tokens, ether] = await Promise.all([
      view.rpc.readContract({ ...token, functionName: "allowance", args: [sponsor, task.profile.contractAddress as Address] }),
      view.rpc.readContract({ ...token, functionName: "balanceOf", args: [sponsor] }),
      view.rpc.getBalance({ address: sponsor }),
    ]);
    return { sponsor, allowance, tokens, ether, headTimestamp: view.latest.timestamp, head: view.latest.number };
  } catch (error) {
    throw known(error, "funding check", new PilotError(503, "The configured chain and escrow could not be verified."));
  }
}

/** What the wallet lacks for the deposit, or null. Said before the wallet is asked, because a wallet only shows that a transaction would fail. */
function shortOfFunds({ sponsor, tokens, ether }: FundingChain, reward: bigint, chainId: number, planned: boolean) {
  const show = (amount: bigint) => rewardDisplay(amount.toString()).display;
  const lacks = [
    ...(tokens < reward ? [`It holds ${show(tokens)} and the reward is ${show(reward)}.`] : []),
    ...(ether === BigInt(0) ? ["It has no ether to pay the network fee."] : []),
  ];
  if (!lacks.length) return null;
  return `Your wallet ${sponsor} cannot make the deposit yet. ${lacks.join(" ")} ${planned ? "If you have already sent the deposit, wait until it is confirmed. Otherwise add funds." : "Add funds, then try again."} ${testFunds(chainId)}`;
}

export function planFunding(id: string, token: string) {
  return chainTransaction(token, { taskId: id, prepare: prepareFunding }, async (client, actor, accounts, chain) => {
    const task = await marketTask(client, id);
    if (task.ownerId !== actor.id) throw notFound();
    competitionRpc(task.profile);
    const contract = task.profile.contractAddress as Address;
    const asset = task.profile.tokenAddress as Address;
    const { submissionEnd, reviewSeconds, challengeSeconds } = chainTimes(task.draft);
    const amount = BigInt(task.draft.rewardAtomic!);
    // Once a plan exists, its wallets stay: the deposit may already be on its way.
    const intent = fundingRecord(task);
    const sponsor = intent?.sponsor ?? await requireWallet(client, actor.id);
    const { primaryReviewerId: primary, backupReviewerId: backup } = task.draft;
    const reviewed = Boolean(primary && backup);
    if (reviewed && (!hasReviewerGrant(accounts, primary!) || !hasReviewerGrant(accounts, backup!))) throw new PilotError(409, "Both reviewers must hold an active grant.");
    const { rows: appointments } = await client.query<{ user_id: string }>("SELECT user_id FROM vector_competitive_appointments WHERE task_id = $1", [id]);
    if (reviewed && [primary, backup].some(reviewer => !appointments.some(item => item.user_id === reviewer))) throw new PilotError(409, "Both appointed reviewers must accept the committed agreement.");
    const reviewerWallet = (reviewer: string) => requireWallet(client, reviewer, "A reviewer is replacing their wallet");
    const primaryWallet = intent ? intent.primary : reviewed ? await reviewerWallet(primary!) : null;
    const backupWallet = intent ? intent.backup : reviewed ? await reviewerWallet(backup!) : null;
    if (reviewed && [sponsor, primaryWallet, backupWallet].includes(task.profile.attestor as Address)) throw new PilotError(409, "The attestor's wallet cannot also be the sponsor's or a reviewer's.");

    // The view behind these values checked the chain ID and the escrow's token before the transaction began.
    const prepared = chain.prepared();
    if (prepared.sponsor !== sponsor) throw new PilotError(503, "The funding wallet changed during this request. Retry the request.", undefined, 1);
    if (prepared.headTimestamp >= submissionEnd || Date.now() >= Date.parse(task.draft.submissionDeadline!)) {
      throw new PilotError(409, "The submission deadline has passed.");
    }
    const allowance = prepared.allowance;
    const escrowKey = fundingKey(sponsor, task.digest);
    if (intent && (await chain.observe(client, task))?.status) throw new PilotError(409, "The committed reward is already recorded on chain.");
    const short = shortOfFunds(prepared, amount, task.profile.chainId, Boolean(intent));
    if (short) throw new PilotError(409, short, undefined, undefined, "insufficient-balance");
    if (!intent) {
      await client.query(`INSERT INTO vector_competitive_funding (task_id, sponsor, primary_wallet, backup_wallet, escrow_key)
        VALUES ($1, $2, $3, $4, $5)`, [id, sponsor, primaryWallet, backupWallet, escrowKey]);
      // Reconciliation scans this escrow's events from shortly before the head at planning time, never from block 0.
      await client.query("INSERT INTO vector_competitive_chain_cursors (task_id, next_block) VALUES ($1, $2)", [id, cursorStart(prepared.head).toString()]);
    }
    return { escrowKey, chainId: task.profile.chainId, from: sponsor,
      approval: allowance >= amount ? null : { to: asset, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, amount] }) },
      funding: { to: contract, data: fundingCall(task, [`0x${task.digest}`, amount, primaryWallet ?? ZERO_ADDRESS, backupWallet ?? ZERO_ADDRESS, submissionEnd, reviewSeconds, challengeSeconds]) },
    };
  });
}

/** The escrow `fund` call of the agreement's generation. Generation 3 also binds the committed lane, generation 4 the attestor and the way to take part. */
function fundingCall(task: MarketTask, args: readonly [`0x${string}`, bigint, Address, Address, bigint, bigint, bigint]) {
  const { generation } = contractGeneration(task.profile);
  if (generation < 3) return encodeFunctionData({ abi: competitionAbi, functionName: "fund", args });
  const lane = laneOf(task.policies);
  if (!lane) throw new PilotError(409, `This agreement has no committed settlement lane for escrow generation ${generation}.`);
  if (generation === 4) {
    const [manifest, reward, primary, backup, submissionEnd, reviewSeconds, challengeSeconds] = args;
    return encodeFunctionData({ abi: competitionAbiV4, functionName: "fund", args: [{ manifest, reward, primary, backup, attestor: (task.profile.attestor ?? ZERO_ADDRESS) as Address,
      submissionEnd, reviewSeconds, challengeSeconds, lane: LANE_CODES[lane], exclusive: participationLimits(task.policies).mode !== "open" }] });
  }
  return encodeFunctionData({ abi: competitionAbiV3, functionName: "fund", args: [...args, LANE_CODES[lane]] });
}

const chainLabels = ["awaiting-confirmation", "confirmed", "paid", "refunded", "timeout-refunded", "unresolved-refunded"] as const;

export function fundingStatus(id: string, token: string) {
  return chainTransaction(token, { taskId: id, readOnly: true }, async (client, actor, _accounts, chain) => {
    const task = await marketSnapshot(client, id);
    if (task.ownerId !== actor.id) throw notFound();
    const observation = await chain.observe(client, task);
    const network = { chainId: task.profile.chainId, label: registeredProfile(task.profile)?.label ?? null };
    if (!task.escrowKey) return { status: "awaiting-funding", enabled: settlementEnabled(task.profile) && Boolean(process.env.VECTOR_COMPETITIVE_RPC_URL), ...network };
    return { status: chainLabels[observation?.status ?? 0], escrowKey: task.escrowKey, enabled: true, ...network };
  });
}

async function freeSlots(client: PoolClient, task: MarketTask) {
  const { rows: [{ used }] } = await client.query<{ used: number }>("SELECT vector_competitive_slots_used($1) AS used", [task.id]);
  return Math.max(0, task.draft.capacity! - used);
}

/** A committed task as people read it. `insider`: somebody who belongs to the agreement, so every material is named (see `relation`). */
export async function projection(client: PoolClient, task: MarketTask, escrowStatus: number | null, insider = false) {
  const { title, objective, scope, deliverables, criteria, selection, capacity, submissionDeadline, rewardAtomic } = task.draft;
  const work = task.draft.work ?? null;
  const materials = await materialList(client, task.id, { inputs: true });
  const named = insider || work?.access === "open";
  return { id: task.id, title, objective, scope, work, ...(await visibleMaterials(client, task.id, materials, named)), deliverables, criteria, selection, capacity, submissionDeadline, rewardAtomic,
    reward: rewardDisplay(rewardAtomic!),
    schedule: stageSchedule(task.draft), mode: taskMode(criteria!),
    chainId: task.profile.chainId, tokenAddress: task.profile.tokenAddress, manifestHash: task.digest, availableSlots: await freeSlots(client, task),
    // Where the reward is: not deposited, in the escrow, or paid out or returned.
    status: escrowStatus === 1 ? "funded" as const : escrowStatus ? "settled" as const : "unfunded" as const,
    // The committed policy terms, disclosed before reservation exactly as sealed in the manifest (null: committed before policies).
    policies: task.policies, setupCheck: task.setupCheck,
    // Named like the materials themselves: only to those who may see them.
    continues: named ? task.continues?.materials ?? null : null };
}

/**
 * What the materials look like before reserving. Open materials are listed in full. Otherwise only their amount and file types
 * are shown: a name or path can itself be confidential.
 */
async function visibleMaterials(client: PoolClient, taskId: string, materials: Material[], open: boolean) {
  const { rows: [{ hidden }] } = await client.query<{ hidden: number }>("SELECT count(*)::int AS hidden FROM vector_competitive_inputs WHERE task_id = $1 AND visibility = 'hidden'", [taskId]);
  const repository = materials.find(item => item.repository)?.repository;
  return { materials: open ? materials : null, feasibility: { count: materials.length, sizeBytes: materials.reduce((size, item) => size + item.sizeBytes, 0), hiddenChecks: hidden,
    repository: repository ? { fileCount: repository.fileCount, contentBytes: repository.contentBytes, types: await repositoryShape(client, taskId) } : null } };
}

/** Automatic, sponsor-reviewed or hybrid, from the committed per-criterion methods. */
export function taskMode(criteria: { method: string }[]) {
  const human = criteria.filter(item => item.method === "sponsor-review@1").length;
  return human === 0 ? "automatic" : human === criteria.length ? "sponsor-reviewed" : "hybrid";
}

function beforeDeadline(task: MarketTask) { return Date.now() < Date.parse(task.draft.submissionDeadline!); }

function open(task: MarketTask, observation: Observation | null) {
  return beforeDeadline(task) && !task.resolved && observation?.status === 1 && observation.timestamp < chainTimes(task.draft).submissionEnd;
}

export async function requireOpen<P>(client: PoolClient, task: MarketTask, chain: TaskChain<P>) {
  if (!beforeDeadline(task)) throw new PilotError(409, "Competitive participation is closed.");
  if (!open(task, await chain.observe(client, task))) throw new PilotError(409, "Competitive participation is closed.");
}

export type DiscoveryQuery = { q: string | null; mode: "automatic" | "sponsor-reviewed" | "hybrid" | null;
  selection: "sponsor-choice" | "first-valid" | "best-measured" | null; participation: ParticipationMode | null; openSlots: boolean; formats: DeliverableFormat[] | null; minRewardAtomic: string | null;
  sort: keyof typeof discoveryOrder; limit: number; offset: number };

const discoveryParams = ["q", "mode", "selection", "participation", "open", "format", "minRewardAtomic", "sort", "limit", "cursor"];
/** SQL: the last recorded state of the escrow of task `t`, or null while Vector has not looked at it yet. */
export const recordedStatus = "(SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1)";
/**
 * SQL: Vector looked and saw no deposit. Sponsors can stop halfway, so such tasks come last and never push open ones off a page.
 * They stay in the list, because the deposit may have arrived since.
 */
const withoutDeposit = `coalesce(${recordedStatus}, 1) = 0`;
export const discoveryOrder = {
  newest: "t.created_at DESC, t.id",
  reward: "(t.draft->>'rewardAtomic')::numeric DESC, t.created_at DESC, t.id",
  deadline: "(t.draft->>'submissionDeadline')::timestamptz ASC, t.created_at DESC, t.id",
  /** The largest share of free places first. */
  places: "vector_competitive_slots_used(t.id)::numeric / (t.draft->>'capacity')::int ASC, t.created_at DESC, t.id",
} as const;

/** Parses discovery search parameters strictly: an unknown parameter or value is a 400, never silently ignored. */
export function discoveryQuery(params: URLSearchParams): DiscoveryQuery {
  const fields: Record<string, string> = {};
  for (const key of new Set(params.keys())) {
    if (!discoveryParams.includes(key)) fields[key] = "Unknown discovery parameter.";
    else if (params.getAll(key).length > 1) fields[key] = "Give this parameter once.";
  }
  const pick = <T extends string>(key: string, allowed: readonly T[]) => {
    const value = params.get(key);
    if (value === null || value === "") return null;
    if (!(allowed as readonly string[]).includes(value)) { fields[key] = `Use one of: ${allowed.join(", ")}.`; return null; }
    return value as T;
  };
  const q = params.get("q")?.trim() || null;
  if (q && q.length > 200) fields.q = "Search with at most 200 characters.";
  const mode = pick("mode", ["automatic", "sponsor-reviewed", "hybrid"] as const);
  const selection = pick("selection", ["sponsor-choice", "first-valid", "best-measured"] as const);
  const participation = pick("participation", PARTICIPATION_MODES);
  const openValue = pick("open", ["true", "false"] as const);
  const formats = [...new Set(params.get("format")?.split(",").filter(Boolean) ?? [])] as DeliverableFormat[];
  if (formats.some(format => !DELIVERABLE_FORMATS.includes(format))) fields.format = `Use one or more of these, with commas between them: ${DELIVERABLE_FORMATS.join(", ")}.`;
  const minRewardAtomic = params.get("minRewardAtomic") || null;
  if (minRewardAtomic && !/^[0-9]{1,78}$/.test(minRewardAtomic)) fields.minRewardAtomic = "Give a whole number in the smallest unit of the token, like rewardAtomic.";
  const sort = pick("sort", ["newest", "reward", "deadline", "places"] as const) ?? "newest";
  const limitText = params.get("limit");
  const limit = limitText === null ? 20 : Number(limitText);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) fields.limit = "Use a page size from 1 to 50.";
  const cursor = params.get("cursor");
  const offset = cursor === null ? 0 : Number(/^o([0-9]{1,4})$/.exec(cursor)?.[1] ?? NaN);
  if (!Number.isInteger(offset)) fields.cursor = "Use the nextCursor value from a previous page.";
  if (Object.keys(fields).length) throw new PilotError(400, "Check the discovery search parameters.", fields);
  return { q, mode, selection, participation, openSlots: openValue === "true", formats: formats.length ? formats : null, minRewardAtomic, sort, limit, offset };
}

/** Escapes LIKE wildcards so a search matches its text literally. */
function likePattern(text: string) {
  return `%${text.replace(/[\\%_]/g, character => `\\${character}`)}%`;
}

/** SQL conditions for the funded tasks that match a search, for a task row `t` and its funding row `f`. */
export function discoveryFilter(query: DiscoveryQuery) {
  const where = ["t.state = 'committed'", "f.task_id IS NOT NULL", "(t.draft->>'submissionDeadline')::timestamptz > statement_timestamp()",
    "NOT EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = t.id)"];
  const values: unknown[] = [];
  if (query.q) {
    values.push(likePattern(query.q));
    where.push(`concat_ws(' ', t.draft->>'title', t.draft->>'objective', t.draft->>'scope', t.draft->>'deliverables', t.draft->>'criteria', t.id::text) ILIKE $${values.length}`);
  }
  if (query.selection) { values.push(query.selection); where.push(`t.draft->'selection'->>'method' = $${values.length}`); }
  if (query.mode) {
    const human = "(SELECT count(*) FROM jsonb_array_elements(t.draft->'criteria') c WHERE c->>'method' = 'sponsor-review@1')";
    where.push(query.mode === "automatic" ? `${human} = 0` : query.mode === "sponsor-reviewed" ? `${human} = jsonb_array_length(t.draft->'criteria')`
      : `${human} BETWEEN 1 AND jsonb_array_length(t.draft->'criteria') - 1`);
  }
  if (query.participation) { values.push(query.participation); where.push(`coalesce(t.draft->'participation'->>'mode', 'open') = $${values.length}`); }
  if (query.openSlots) where.push("(t.draft->>'capacity')::int > vector_competitive_slots_used(t.id)");
  if (query.formats) { values.push(query.formats); where.push(`EXISTS (SELECT FROM jsonb_array_elements(t.draft->'deliverables') d WHERE d->>'format' = ANY($${values.length}::text[]))`); }
  if (query.minRewardAtomic) { values.push(query.minRewardAtomic); where.push(`(t.draft->>'rewardAtomic')::numeric >= $${values.length}::numeric`); }
  return { where, values };
}

/**
 * Lists funded tasks without locking task rows, filtered, sorted and paged in SQL. All tasks share one chain view;
 * their observations are validated and recorded in one short transaction. A task whose chain state is unavailable, stale
 * or contested is omitted (fail closed), so a page can hold fewer than `limit` tasks; `nextCursor` is null on the last page.
 */
export async function discover(token: string, query: DiscoveryQuery = discoveryQuery(new URLSearchParams())) {
  const admission = await chainAdmission(token);
  const actor = authorize(admission.lookup, "tasks:read");
  const { where, values } = discoveryFilter(query);
  values.push(query.limit + 1, query.offset);
  let rows: MarketTask[];
  try {
    rows = (await database().query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE ${where.join(" AND ")}
      ORDER BY ${withoutDeposit}, ${discoveryOrder[query.sort]} LIMIT $${values.length - 1} OFFSET $${values.length}`, values)).rows;
  } catch (error) { throw known(error, "discovery", unavailable()); }
  const more = rows.length > query.limit;
  rows = rows.slice(0, query.limit);
  const nextCursor = more && query.offset + query.limit <= 9999 ? `o${query.offset + query.limit}` : null;
  const observed = await inspectTasks(rows, admission.notBefore);
  return transaction(token, async (client) => {
    const current = new Map((await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = ANY($1::uuid[])`,
      [rows.map(row => row.id)])).rows.map(task => [task.id, task]));
    const entries: { task: MarketTask; observation: Observation }[] = [];
    for (const row of rows) {
      const task = current.get(row.id);
      const observation = observed.get(row.id);
      if (task?.state === "committed" && task.escrowKey === row.escrowKey && observation && !(observation instanceof PilotError)) entries.push({ task, observation });
    }
    const conflicts = await settleObservations(client, admission.ticket, entries.map(({ task, observation }) => ({ taskId: task.id, observation })), false);
    const tasks = [];
    for (const { task, observation } of entries) if (!conflicts.has(task.id) && open(task, observation)) tasks.push({ ...(await projection(client, task, observation.status)), role: taskRole(task, actor.id) });
    return { tasks, nextCursor };
  }, "tasks:read");
}

type Relation = { role: TaskRole; reservation: Reservation | null; insider: boolean };

/**
 * What the caller is to an agreement. Insiders can read it for as long as it exists: whoever took a place and still holds or used it,
 * and in a person's own session the sponsor and the reviewers with an active grant. An agent credential only ever acts for a participant.
 */
export async function relation(client: PoolClient, task: MarketTask, actorId: string, accounts: Directory, human: boolean): Promise<Relation> {
  const role = taskRole(task, actorId);
  const reservation = await activeReservation(client, task.id, actorId);
  return { role, reservation, insider: reservation !== null || (human && (role === "sponsor" || (role === "reviewer" && hasReviewerGrant(accounts, actorId)))) };
}

const CLOSED = { reason: "closed" as const, message: "The time to submit has ended." };

/** One task for one account: what was agreed, and what this account can do now. */
async function taskView(client: PoolClient, task: MarketTask, actorId: string, { role, reservation, insider }: Relation, row: LifecycleRow, chainNow?: bigint) {
  const lifecycle = lifecycleOf(row, chainNow);
  const closed = lifecycle.phase !== "open";
  const projected = await projection(client, task, row.escrowStatus, insider);
  const eligibility: ReservationEligibility = closed && reservation?.state === "active" ? { role, canReserve: false, ...CLOSED }
    : await reservationEligibility(client, task, actorId, reservation, projected.availableSlots);
  const proposal = participationLimits(task.policies).mode === "assigned" && role === "participant" ? await ownProposal(client, task.id, actorId) : null;
  const latest = reservation?.state === "consumed" ? await entryState(client, task, actorId) : null;
  const entry = latest && closed ? { ...latest, canRevise: false, ...CLOSED } : latest;
  return { task: { ...projected, sponsorRecord: await sponsorRecord(client, task) }, lifecycle, reservation, eligibility, ...(entry ? { entry } : {}), ...(proposal ? { proposal } : {}), actions: participantActions(task, reservation, eligibility, entry, proposal) };
}

/**
 * A task: for its insiders at any time, from what was last recorded about the chain, and for everybody else only while the chain
 * itself says that it is open. What was withdrawn before it opened is there only for its sponsor.
 */
export async function discoverTask(id: string, token: string, human = false) {
  const own = await transaction(token, async (client, actor, accounts) => {
    const task = await marketSnapshot(client, id, human ? actor.id : undefined);
    const mine = await relation(client, task, actor.id, accounts, human);
    return mine.insider ? taskView(client, task, actor.id, mine, await lifecycleRow(client, id)) : null;
  }, "tasks:read");
  return own ?? chainTransaction(token, { scope: "tasks:read", taskId: id, readOnly: true }, async (client, actor, accounts, chain) => {
    const task = await marketSnapshot(client, id);
    const observation = await chain.observe(client, task);
    if (!open(task, observation)) throw notFound();
    const row = { ...await lifecycleRow(client, id), escrowStatus: observation!.status };
    return taskView(client, task, actor.id, await relation(client, task, actor.id, accounts, human), row, observation!.timestamp);
  });
}

/** A server decision on one action: whether it is allowed now, a stable reason code when not, and its deadline. */
export type ActionDecision = { allowed: boolean; reason: string | null; deadline?: string; retryAfter?: number };

/**
 * The caller's next participant actions, from the same state the mutations check. Advisory only: `reserveSlot`,
 * `releaseSlot` and submission upload re-check everything under their locks.
 */
export function participantActions(task: MarketTask, reservation: Reservation | null, eligibility: ReservationEligibility, entry: EntryState | null = null, proposal: Proposal | null = null) {
  const deadline = task.draft.submissionDeadline!;
  const closed = eligibility.reason === CLOSED.reason;
  const active = reservation?.state === "active" && !closed;
  const { mode, maxHoldSeconds } = participationLimits(task.policies);
  const until = active ? extendedUntil(task, reservation!) : null;
  const holdsUntil = active ? new Date(Math.min(reservation!.expiresAt.getTime(), Date.parse(deadline))).toISOString() : undefined;
  const blocked = eligibility.role !== "participant" ? eligibility.reason : reservation?.state === "consumed" ? "submitted" : closed ? CLOSED.reason : "no-reservation";
  return {
    reserve: { allowed: eligibility.canReserve, reason: eligibility.reason, deadline, ...(eligibility.retryAfter ? { retryAfter: eligibility.retryAfter } : {}) } satisfies ActionDecision,
    submit: (active ? { allowed: true, reason: null, deadline: holdsUntil } : { allowed: false, reason: blocked }) satisfies ActionDecision,
    /** Submitting again, which replaces the submission named here. */
    ...(entry && entry.maxRevisions > 1 ? { revise: { allowed: entry.canRevise, reason: entry.reason, deadline, replaces: entry.submissionId } } : {}),
    release: (active ? { allowed: true, reason: null, deadline: holdsUntil } : { allowed: false, reason: blocked }) satisfies ActionDecision,
    ...(active && maxHoldSeconds !== null ? { extend: { allowed: until !== null, reason: until ? null : "longest-reservation", ...(until ? { until: until.toISOString() } : {}) } } : {}),
    ...(mode === "assigned" && !reservation ? { propose: (proposal?.state === "open" ? { allowed: false, reason: "proposal-sent" }
      : { allowed: eligibility.reason === "assigned-by-sponsor", reason: eligibility.reason === "assigned-by-sponsor" ? null : eligibility.reason, deadline }) satisfies ActionDecision } : {}),
  };
}

export type TaskRole = "sponsor" | "reviewer" | "participant";

/** The sponsor, a reviewer whom the agreement names, or a potential participant. */
export function taskRole(task: MarketTask, id: string): TaskRole {
  if (task.ownerId === id) return "sponsor";
  return [task.draft.primaryReviewerId, task.draft.backupReviewerId].includes(id) ? "reviewer" : "participant";
}

/**
 * Whether the caller may reserve now, and if not why, computed with the same rules `reserveSlot` enforces so that a
 * client never offers an action the server will refuse. Advisory: `reserveSlot` re-checks everything under its locks.
 */
export type ReservationEligibility = { role: TaskRole; canReserve: boolean; reason: string | null; message: string; retryAfter?: number };

export async function reservationEligibility(client: PoolClient, task: MarketTask, actorId: string, reservation: Reservation | null,
  availableSlots: number): Promise<ReservationEligibility> {
  const role = taskRole(task, actorId);
  const refuse = (reason: string, message: string, retryAfter?: number): ReservationEligibility =>
    ({ role, canReserve: false, reason, message, ...(retryAfter ? { retryAfter } : {}) });
  if (role === "sponsor") return refuse("sponsor", "You sponsor this task, so you cannot enter it.");
  if (role === "reviewer") return refuse("reviewer", "You are an appointed reviewer of this task, so you cannot enter it.");
  if (reservation?.state === "consumed") return refuse("submitted", "You have already submitted to this task.");
  if (reservation) return { role, canReserve: false, reason: "reserved", message: "You hold an active reservation." };
  if (!(await linkedWallet(client, actorId))) {
    const problem = await noWallet(client, actorId);
    return refuse(problem.code as string, problem.message, problem.retryAfter);
  }
  const limits = participationLimits(task.policies);
  if (limits.mode === "assigned") return refuse("assigned-by-sponsor", "The sponsor chooses who does this task. Send a proposal.");
  if (availableSlots <= 0) return refuse("full", limits.mode === "claim" ? "Somebody else is working on this task. It becomes free if they do not finish." : "Every submission slot is taken.");
  if (limits.maxReservationsPerAccount !== null || limits.cooldownSeconds) {
    const { rows: [history] } = await client.query<{ count: number; last: Date | null; now: Date }>(`SELECT count(*)::int AS count,
      max(CASE WHEN state IN ('active', 'expired') THEN expires_at ELSE closed_at END) AS last, clock_timestamp() AS now
      FROM vector_competitive_reservations WHERE task_id = $1 AND operator_id = $2`, [task.id, actorId]);
    const refusal = reservationRefusal(history, limits);
    // reservationRefusal always names its code (reservation-limit or reservation-cooldown).
    if (refusal) return refuse(refusal.code as string, refusal.message, refusal.retryAfter);
  }
  return { role, canReserve: true, reason: null, message: limits.mode === "claim" ? "You can claim this task." : "You can reserve a slot." };
}

export async function activeReservation(client: PoolClient, id: string, operator: string) {
  const { rows: [row] } = await client.query<Reservation>(`SELECT ${reservationColumns} FROM vector_competitive_reservations
    WHERE task_id = $1 AND operator_id = $2 AND (state = 'consumed' OR (state = 'active' AND expires_at > clock_timestamp()))`, [id, operator]);
  return row ?? null;
}

/**
 * U-8 (provisional policies per-task-reservation-limits@1, per-task-reservation-terms@2 and per-task-participation-terms@3): the limits a sponsor committed in the agreement. They count
 * every reservation of the account, whichever credential made it. Agreements committed without policies have none.
 */
export function reservationRefusal(history: { count: number; last: Date | null; now: Date }, limits: Participation) {
  if (limits.maxReservationsPerAccount !== null && history.count >= limits.maxReservationsPerAccount) {
    const max = limits.maxReservationsPerAccount;
    return new PilotError(409, `This task's agreement allows ${max} reservation${max === 1 ? "" : "s"} per account, and this account has used them.`, undefined, undefined, "reservation-limit");
  }
  const cooldown = limits.cooldownSeconds * 1000;
  if (cooldown && history.last && history.last.getTime() > history.now.getTime() - cooldown) {
    const retry = Math.ceil((history.last.getTime() + cooldown - history.now.getTime()) / 1000);
    return new PilotError(429, "This task's agreement sets a cool-down after a released or lapsed reservation. Retry later.", undefined, retry, "reservation-cooldown");
  }
  return null;
}

export function reserveSlot(id: string, token: string, digest: unknown) {
  return chainTransaction(token, { scope: "reservations:write", taskId: id }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, id);
    if (digest !== task.digest) throw new PilotError(409, "Accept the current manifest hash to reserve a slot.");
    if (participantConflict(task, actor.id)) throw new PilotError(403, "Sponsors and appointed reviewers cannot enter their own competition.");
    await requireOpen(client, task, chain);
    const existing = await activeReservation(client, id, actor.id);
    if (existing) return { reservation: existing };
    const address = await requireWallet(client, actor.id);
    const limits = participationLimits(task.policies);
    if (limits.mode === "assigned") throw new PilotError(409, "The sponsor chooses who does this task. Send a proposal.", undefined, undefined, "assigned-by-sponsor");
    if (await freeSlots(client, task) <= 0) throw new PilotError(409, limits.mode === "claim" ? "Somebody else is working on this task." : "There are no open submission slots.", undefined, undefined, "full");
    await client.query(`UPDATE vector_competitive_reservations SET state = 'expired', closed_at = clock_timestamp()
      WHERE task_id = $1 AND state = 'active' AND expires_at <= clock_timestamp()`, [id]);
    if (limits.maxReservationsPerAccount !== null || limits.cooldownSeconds) {
      const { rows: [history] } = await client.query<{ count: number; last: Date | null; now: Date }>(`SELECT count(*)::int AS count,
        max(CASE WHEN state IN ('active', 'expired') THEN expires_at ELSE closed_at END) AS last, clock_timestamp() AS now
        FROM vector_competitive_reservations WHERE task_id = $1 AND operator_id = $2`, [id, actor.id]);
      const refusal = reservationRefusal(history, limits);
      if (refusal) throw refusal;
    }
    return { reservation: await insertReservation(client, task, actor.id, address, { agent: actor.agent }) };
  });
}

/** Under the task lock, after every check. `proposalId` names the accepted proposal of an assigned task. */
export async function insertReservation(client: PoolClient, task: MarketTask, operatorId: string, address: string, { proposalId = null, agent = null }: { proposalId?: string | null; agent?: string | null }) {
  // The escrow pays none of these, so nobody could be paid for work under this reservation.
  if ([task.profile.attestor, task.profile.contractAddress, task.profile.tokenAddress].includes(address.toLowerCase())) throw new PilotError(409, "The escrow cannot pay your linked wallet. It belongs to this deployment.");
  const { rows: [reservation] } = await client.query<Reservation>(`INSERT INTO vector_competitive_reservations
    (id, task_id, operator_id, payout_address, expires_at, created_at, proposal_id, agent)
    SELECT $1, $2, $3, $4, least($5::timestamptz, now_at + make_interval(secs => $6)), now_at, $7, $8
    FROM (SELECT clock_timestamp() AS now_at) instant WHERE $5::timestamptz > now_at RETURNING ${reservationColumns}`,
  [randomUUID(), task.id, operatorId, address, task.draft.submissionDeadline, participationLimits(task.policies).reservationSeconds, proposalId, agent]);
  if (!reservation) throw new PilotError(409, "The submission deadline has passed.");
  return reservation;
}

/** When the caller's reservation would end if they extended it now, or null when that would gain nothing. */
export function extendedUntil(task: MarketTask, reservation: Reservation, now = Date.now()): Date | null {
  const { reservationSeconds, maxHoldSeconds } = participationLimits(task.policies);
  if (maxHoldSeconds === null || reservation.state !== "active") return null;
  const until = Math.min(now + reservationSeconds * 1000, reservation.createdAt.getTime() + maxHoldSeconds * 1000, Date.parse(task.draft.submissionDeadline!));
  return until > reservation.expiresAt.getTime() ? new Date(until) : null;
}

/** Extends the caller's reservation by one reservation length from now, within the total that the agreement allows. */
export function extendSlot(id: string, token: string) {
  return chainTransaction(token, { scope: "reservations:write", taskId: id }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, id);
    await requireOpen(client, task, chain);
    const reservation = await activeReservation(client, id, actor.id);
    if (reservation?.state !== "active") throw new PilotError(409, "You have no reservation to extend. If it ended, reserve again.", undefined, undefined, "no-reservation");
    if (participationLimits(task.policies).maxHoldSeconds === null) throw new PilotError(409, "This task's agreement does not allow extending a reservation.", undefined, undefined, "not-extendable");
    const until = extendedUntil(task, reservation);
    // Asking again with nothing to gain is not an error: the reservation stands.
    if (!until) return { reservation, extended: false };
    const { rows: [extended] } = await client.query<Reservation>(`UPDATE vector_competitive_reservations SET expires_at = $2 WHERE id = $1 RETURNING ${reservationColumns}`, [reservation.id, until]);
    return { reservation: extended, extended: true };
  });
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

/** SQL: what this platform has recorded about the work of an account. */
export const workRecord = (account: string) => `jsonb_build_object(
  'submitted', (SELECT count(DISTINCT s.task_id) FROM vector_competitive_submissions s WHERE s.operator_id = ${account}),
  'won', (SELECT count(*) FROM vector_competitive_resolutions x JOIN vector_competitive_submissions s ON s.task_id = x.task_id AND s.operator_id = ${account}
    AND s.id::text = convert_from(x.content, 'UTF8')::jsonb->>'winner'),
  'lapsed', (SELECT count(*) FROM vector_competitive_reservations l WHERE l.operator_id = ${account} AND (l.state = 'expired' OR (l.state = 'active' AND l.expires_at <= clock_timestamp()))))`;
export type WorkRecord = { submitted: number; won: number; lapsed: number };

/** What became of the rewards that a sponsor put into escrow for other tasks, from what was last recorded about the chain. */
export async function sponsorRecord(client: PoolClient, task: MarketTask) {
  const { rows: [record] } = await client.query<{ funded: number; paid: number; returned: number; unsettled: number }>(`SELECT count(*)::int AS funded, count(*) FILTER (WHERE seen.status = 2)::int AS paid,
      count(*) FILTER (WHERE seen.status IN (3, 5))::int AS returned, count(*) FILTER (WHERE seen.status = 4)::int AS unsettled
    FROM vector_competitive_tasks t CROSS JOIN LATERAL (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) seen
    WHERE t.owner_id = $1 AND t.id <> $2 AND seen.status BETWEEN 1 AND 5`, [task.ownerId, task.id]);
  return record;
}

export function participationHistory(token: string) {
  return transaction(token, async (client, actor) => {
    const { rows } = await client.query<Reservation & LifecycleRow & { title: string; manifestHash: string; agent: string | null; submissionId: string | null; revision: number | null; changesRequested: boolean; taskState: LifecycleRow["state"];
      verification: string | null; escalated: boolean | null; winner: string | null }>(`SELECT r.id, r.task_id AS "taskId",
      r.payout_address AS "payoutAddress", r.created_at AS "createdAt", r.expires_at AS "expiresAt",
      CASE WHEN r.state = 'active' AND r.expires_at <= clock_timestamp() THEN 'expired' ELSE r.state END AS state,
      CASE WHEN s.id IS NULL THEN r.agent ELSE (SELECT d.agent FROM vector_competitive_submissions d WHERE d.id = s.id) END AS agent, t.draft->>'title' AS title, (SELECT m.digest FROM vector_competitive_manifests m WHERE m.task_id = t.id) AS "manifestHash", t.draft, t.state AS "taskState", s.id AS "submissionId", s.revision, (SELECT count(*)::int FROM vector_change_requests c WHERE c.submission_id = s.id) > 0 AS "changesRequested", j.status AS verification, j.escalated_at IS NOT NULL AS escalated,
      (SELECT convert_from(x.content, 'UTF8')::jsonb->>'winner' FROM vector_competitive_resolutions x WHERE x.task_id = t.id) AS winner, ${lifecycleColumns}
      FROM vector_competitive_reservations r JOIN vector_competitive_tasks t ON t.id=r.task_id
      LEFT JOIN vector_competitive_entries s ON s.reservation_id=r.id LEFT JOIN vector_competitive_jobs j ON j.submission_id = s.id
      WHERE r.operator_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [actor.id]);
    const { rows: proposals } = await client.query<LifecycleRow & { taskId: string; title: string; manifestHash: string; proposal: Proposal["state"]; reply: string | null; createdAt: Date }>(`SELECT DISTINCT ON (p.task_id) p.task_id AS "taskId",
      t.draft->>'title' AS title, (SELECT m.digest FROM vector_competitive_manifests m WHERE m.task_id = t.id) AS "manifestHash", p.state AS proposal, p.reply, p.created_at AS "createdAt", t.draft, t.state, ${lifecycleColumns}
      FROM vector_proposals p JOIN vector_competitive_tasks t ON t.id = p.task_id
      WHERE p.operator_id = $1 AND p.state <> 'withdrawn' ORDER BY p.task_id, p.created_at DESC LIMIT 100`, [actor.id]);
    const { rows: [{ record }] } = await client.query<{ record: WorkRecord }>(`SELECT ${workRecord("$1::text")} AS record`, [actor.id]);
    return { record, proposals: proposals.map(({ draft, escrowStatus, fundingPlanned, resolutionDecision, serverNow, state, recoveryHours, readyAt, observedChainNow, proposal, ...row }) => ({ ...row, state: proposal,
      lifecycle: lifecycleOf({ draft, escrowStatus, fundingPlanned, resolutionDecision, serverNow, state, recoveryHours, readyAt, observedChainNow }) })),
    reservations: rows.map(({ draft, escrowStatus, fundingPlanned, resolutionDecision, serverNow, taskState, winner, recoveryHours, readyAt, observedChainNow, ...row }) => ({ ...row,
      outcome: !resolutionDecision || !row.submissionId ? null : winner === row.submissionId ? "won" : "not-selected",
      lifecycle: lifecycleOf({ draft, escrowStatus, fundingPlanned, resolutionDecision, serverNow, state: taskState, recoveryHours, readyAt, observedChainNow }) })) };
  }, "tasks:read");
}

/** The exact agreement, or one of its input files that are not hidden, for an insider. */
export function participationInput(taskId: string, token: string, inputId?: string, human = false) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketSnapshot(client, taskId);
    if (!(await relation(client, task, actor.id, accounts, human)).insider) throw notFound();
    if (inputId) {
      const { rows: [file] } = await client.query<{ name: string; content: Buffer; digest: string }>(`SELECT name, content, digest
        FROM vector_competitive_inputs WHERE task_id = $1 AND id = $2 AND visibility = 'public'`, [taskId, inputId]);
      if (!file) throw notFound();
      return { file };
    }
    const { rows: [manifest] } = await client.query<{ content: Buffer }>("SELECT content FROM vector_competitive_manifests WHERE task_id = $1", [taskId]);
    return { file: { name: `vector-manifest-${taskId}.json`, content: manifest.content, digest: task.digest } };
  }, "tasks:read");
}
