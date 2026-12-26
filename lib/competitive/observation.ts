import { performance } from "node:perf_hooks";
import type { Address, Hex } from "viem";
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { known } from "../platform/report.ts";
import { confirmationDepth, laneOf, participationLimits } from "./policies.ts";
import { contractGeneration, escrowCodeMatches } from "./contracts.ts";
import { chainTimes, competitionAbi, competitionAbiV3, competitionAbiV4, competitionRpc, fundingRecord, LANE_CODES, ZERO_ADDRESS, type FundingRecord, type MarketTask, type Profile } from "./funding.ts";

/**
 * Chain reads happen before any database transaction that locks marketplace rows.
 *
 * Ordering. Every request takes a ticket (the highest committed observation id) under a shared advisory lock before its
 * first RPC read. Recording a status change takes the same lock exclusively. An observation recorded after the ticket may
 * come from a read that started before or after this request's read, so a disagreement with it fails closed and the
 * client retries. A retry takes a later ticket, so it cannot be refused by the same concurrent observation again.
 *
 * Redundancy. Only funding status transitions are stored. Concurrent requests at the same chain head share one view,
 * one escrow read per task and one branch confirmation, but never reuse work that started before their ticket.
 */
export interface Observation {
  status: number;
  recorded: boolean;
  block: bigint;
  hash: Hex;
  timestamp: bigint;
  headTimestamp: bigint;
  /** Generation 4, for this agreement's escrow. `readyAt`: when the announced outcome can be executed; null without one. */
  readyAt?: bigint | null;
  /** The digest that was announced. */
  proposal?: Hex | null;
  attestorRetired?: boolean;
  /** Until when at least the others can act after the attestor cancelled an announcement; null otherwise. */
  extendedTo?: bigint | null;
}

export interface ChainView {
  rpc: ReturnType<typeof competitionRpc>;
  profile: Profile;
  latest: { number: bigint; timestamp: bigint };
  block: { number: bigint; hash: Hex; timestamp: bigint };
}

const OBSERVATION_LOCK = "hashtextextended('vector.competitive.chain-observations', 0)";
type Flight<T> = { started: number; promise: Promise<T> };
const flights = new Map<string, Flight<unknown>>();

function shared<T>(key: string, notBefore: number, work: () => Promise<T>): Promise<T> {
  const current = flights.get(key) as Flight<T> | undefined;
  if (current && current.started >= notBefore) return current.promise;
  const flight: Flight<T> = { started: performance.now(), promise: Promise.resolve().then(work) };
  flights.set(key, flight);
  const clear = () => { if (flights.get(key) === flight) flights.delete(key); };
  flight.promise.then(clear, clear);
  return flight.promise;
}

function deployment(profile: Profile) {
  return `${process.env.VECTOR_COMPETITIVE_RPC_URL ?? ""}|${profile.chainId}|${profile.contractAddress}|${profile.tokenAddress}`;
}

export const chainUnavailable = () => new PilotError(503, "The blockchain does not answer right now, and without it nobody can say what is open or paid. Nothing is lost. Try again in a minute.");
export const chainChanged = () => new PilotError(503, "The chain state changed while this request was in progress. Retry the request.", undefined, 1);

/** One consistent read of the chain head and the block at the configured confirmation depth below it. */
export function chainView(profile: Profile, notBefore: number): Promise<ChainView> {
  const rpc = competitionRpc(profile);
  return shared(`view|${deployment(profile)}`, notBefore, async () => {
    const [network, latest] = await Promise.all([rpc.getChainId(), rpc.getBlock()]);
    if (network !== profile.chainId) throw new Error("Wrong network");
    // The observed block has `depth` confirmations: the head counts as the first.
    const depth = BigInt(confirmationDepth(profile) - 1);
    const block = latest.number >= depth ? await rpc.getBlock({ blockNumber: latest.number - depth }) : await rpc.getBlock({ blockNumber: BigInt(0) });
    const asset = await rpc.readContract({ address: profile.contractAddress as Address, abi: competitionAbi, functionName: "token", blockNumber: block.number });
    if (asset.toLowerCase() !== profile.tokenAddress) throw new Error("Wrong escrow token");
    await escrowIdentity(rpc, profile, block.number);
    return { rpc, profile, latest: { number: latest.number, timestamp: latest.timestamp }, block: { number: block.number, hash: block.hash, timestamp: block.timestamp } };
  });
}

/**
 * The configured escrow must be the registered contract of the agreement's generation: runtime code equal to the
 * compiled source (metadata and token slots aside) and, for generation 2, VERSION() equal to the registered version.
 * A mismatch is a deployment error, not an outage, so it is reported as such and never retried silently.
 * The result is cached per deployment and block-independent, since deployed code cannot change at an address.
 */
const identities = new Map<string, Promise<void>>();
export const escrowMismatch = () => new PilotError(503, "The configured escrow contract is not the registered contract for this settlement profile.", undefined, undefined, "escrow-mismatch");
function escrowIdentity(rpc: ReturnType<typeof competitionRpc>, profile: Profile, blockNumber: bigint) {
  const key = `${deployment(profile)}|${profile.version}`;
  const cached = identities.get(key);
  if (cached) return cached;
  const check = (async () => {
    const generation = contractGeneration(profile);
    const code = await rpc.getCode({ address: profile.contractAddress as Address, blockNumber });
    if (!code || code === "0x") throw escrowMismatch();
    if (!escrowCodeMatches(generation.generation, code, profile.tokenAddress)) throw escrowMismatch();
    if (generation.version !== null) {
      const version = await rpc.readContract({ address: profile.contractAddress as Address, abi: competitionAbi, functionName: "VERSION", blockNumber });
      if (version !== generation.version) throw escrowMismatch();
    }
  })();
  identities.set(key, check);
  // Only a verified identity is cached; an RPC failure or a mismatch is checked again on the next read.
  check.catch(() => { if (identities.get(key) === check) identities.delete(key); });
  return check;
}

/** Reads one escrow at the view's block. `at` is when the read completed, identical for every caller sharing it. */
function escrowAt(view: ChainView, key: Hex) {
  return shared(`escrow|${deployment(view.profile)}|${view.block.hash}|${key}`, 0, async () => {
    // Generation 3 returns the bound lane, generation 4 also what it adds; earlier generations have neither.
    const address = view.profile.contractAddress as Address;
    const { generation } = contractGeneration(view.profile);
    const record: { sponsor: Address; manifest: Hex; reward: bigint; primary: Address; backup: Address; submissionEnd: bigint; challengeEnd: bigint; status: number; lane?: number;
      attestor?: Address; exclusive?: boolean; attestorRetired?: boolean; readyAt?: bigint; proposal?: Hex; extendedTo?: bigint } = generation === 4
        ? await view.rpc.readContract({ address, abi: competitionAbiV4, functionName: "getEscrow", args: [key], blockNumber: view.block.number })
        : generation === 3 ? await view.rpc.readContract({ address, abi: competitionAbiV3, functionName: "getEscrow", args: [key], blockNumber: view.block.number })
        : await view.rpc.readContract({ address, abi: competitionAbi, functionName: "getEscrow", args: [key], blockNumber: view.block.number });
    return { record, at: performance.now() };
  });
}

/** The observed block is still canonical after the reads that depend on it. */
function confirmed(view: ChainView, notBefore: number) {
  return shared(`confirm|${deployment(view.profile)}|${view.block.hash}`, notBefore, async () =>
    (await view.rpc.getBlock({ blockNumber: view.block.number })).hash === view.block.hash);
}

type Escrow = Awaited<ReturnType<typeof escrowAt>>["record"];

function evaluate(task: MarketTask, intent: FundingRecord, record: Escrow, view: ChainView): Observation {
  const base = { block: view.block.number, hash: view.block.hash, timestamp: view.block.timestamp, headTimestamp: view.latest.timestamp };
  if (record.status === 0) return { status: 0, recorded: false, ...base };
  const { submissionEnd, challengeEnd } = chainTimes(task.draft);
  const { generation } = contractGeneration(task.profile);
  const matches = record.sponsor.toLowerCase() === intent.sponsor && record.manifest === `0x${task.digest}`
    && record.reward === BigInt(task.draft.rewardAtomic!) && record.primary.toLowerCase() === (intent.primary ?? ZERO_ADDRESS)
    && record.backup.toLowerCase() === (intent.backup ?? ZERO_ADDRESS) && record.submissionEnd === submissionEnd && record.challengeEnd === challengeEnd
    // Generation 3 binds the committed lane; an escrow funded with another lane is not this agreement's escrow.
    && (generation < 3 || record.lane === laneCode(task))
    // Generation 4 also binds the attestor and whether one participant works at a time.
    && (generation < 4 || (record.attestor!.toLowerCase() === (task.profile.attestor ?? ZERO_ADDRESS) && record.exclusive === (participationLimits(task.policies).mode !== "open")));
  return { status: matches ? record.status : 0, recorded: true, ...base,
    ...(matches && generation === 4 ? { readyAt: record.readyAt || null, proposal: record.readyAt ? record.proposal! : null, attestorRetired: record.attestorRetired!, extendedTo: record.extendedTo || null } : {}) };
}

function laneCode(task: MarketTask) {
  const lane = laneOf(task.policies);
  return lane ? LANE_CODES[lane] : -1;
}

/** Observes every funded task with one head view per deployment. Failures are returned per task, never thrown. */
export async function inspectTasks(tasks: MarketTask[], notBefore: number) {
  const results = new Map<string, Observation | PilotError>();
  const groups = new Map<string, { profile: Profile; tasks: MarketTask[] }>();
  for (const task of tasks) {
    if (!fundingRecord(task)) continue;
    try { competitionRpc(task.profile); }
    catch (error) {
      results.set(task.id, error instanceof PilotError ? error : chainUnavailable());
      continue;
    }
    const key = deployment(task.profile);
    const group = groups.get(key) ?? { profile: task.profile, tasks: [] };
    group.tasks.push(task);
    groups.set(key, group);
  }
  await Promise.all([...groups.values()].map(async ({ profile, tasks: members }) => {
    try {
      const view = await chainView(profile, notBefore);
      const records = await Promise.all(members.map(task => escrowAt(view, task.escrowKey!).catch(() => null)));
      // The canonical check must start after every read it vouches for has completed.
      const readsDone = Math.max(0, ...records.map(read => read?.at ?? 0));
      if (!(await confirmed(view, readsDone))) throw new Error("Chain changed during observation");
      members.forEach((task, index) => {
        const read = records[index];
        results.set(task.id, read ? evaluate(task, fundingRecord(task)!, read.record, view) : chainUnavailable());
      });
    } catch (error) {
      const failure = known(error, "chain", chainUnavailable());
      for (const task of members) results.set(task.id, failure);
    }
  }));
  return results;
}

export async function observationTicket(client: PoolClient): Promise<string> {
  await client.query(`SELECT pg_advisory_xact_lock_shared(${OBSERVATION_LOCK})`);
  const { rows: [row] } = await client.query<{ ticket: string }>("SELECT coalesce(max(id), 0)::text AS ticket FROM vector_competitive_chain_observations");
  return row.ticket;
}

export type ObservationEntry = { taskId: string; observation: Observation };

/**
 * Validates observations against those recorded since the ticket and, when `persist` is set, stores status transitions.
 * Read-only requests pass `persist: false`: they still fail closed on a conflicting concurrent observation but never
 * write; transitions are recorded by write operations and by the reconciler.
 * Returns the tasks whose observation conflicts with a concurrent one. Callers must treat those as unknown.
 * Call after any marketplace row locks the transaction needs, so lock order stays rows → advisory lock.
 */
export async function settleObservations(client: PoolClient, ticket: string, entries: ObservationEntry[], persist = true): Promise<Set<string>> {
  const conflicts = new Set<string>();
  if (!entries.length) return conflicts;
  const ids = entries.map(entry => entry.taskId);
  const latestStatus = async () => new Map((await client.query<{ task_id: string; status: number }>(`SELECT DISTINCT ON (task_id) task_id, status
    FROM vector_competitive_chain_observations WHERE task_id = ANY($1::uuid[]) ORDER BY task_id, id DESC`, [ids])).rows.map(row => [row.task_id, row.status]));
  const before = await latestStatus();
  const transition = persist && entries.some(entry => before.get(entry.taskId) !== entry.observation.status);
  await client.query(`SELECT ${transition ? "pg_advisory_xact_lock" : "pg_advisory_xact_lock_shared"}(${OBSERVATION_LOCK})`);
  const { rows: newer } = await client.query<{ task_id: string; status: number }>(`SELECT task_id, status FROM vector_competitive_chain_observations
    WHERE task_id = ANY($1::uuid[]) AND id > $2::bigint`, [ids, ticket]);
  for (const row of newer) {
    if (entries.some(entry => entry.taskId === row.task_id && entry.observation.status !== row.status)) conflicts.add(row.task_id);
  }
  const latest = transition ? await latestStatus() : before;
  for (const { taskId, observation } of entries) {
    if (conflicts.has(taskId) || latest.get(taskId) === observation.status || !persist) continue;
    // Only reachable without the exclusive lock if a concurrent transition was recorded, which is already a conflict.
    if (!transition) { conflicts.add(taskId); continue; }
    await client.query("INSERT INTO vector_competitive_chain_observations (task_id, status, block_number, block_hash) VALUES ($1, $2, $3, $4)",
      [taskId, observation.status, observation.block.toString(), observation.hash]);
  }
  return conflicts;
}
