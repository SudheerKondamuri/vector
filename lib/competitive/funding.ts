import type { Continuation } from "../work/records.ts";
import { createPublicClient, encodeAbiParameters, http, keccak256, parseAbi, type Address, type Hex } from "viem";
import { baseSepolia, foundry } from "viem/chains";
import { PilotError } from "../platform/errors.ts";
import type { sealedBaseline } from "../work/setup.ts";
import { LEGACY_SETTLEMENT_PROFILES, registeredProfile, rpcProblem, SETTLEMENT_PROFILES, type Policies } from "./policies.ts";
import type { AgreementDraft } from "./types.ts";

/** Generations 1 and 2. Events and `settle` are shared with generation 3; `fund`, `getEscrow` and the fallback differ. */
export const competitionAbi = parseAbi([
  "struct Escrow { address sponsor; bytes32 manifest; uint128 reward; address primary; address backup; uint64 submissionEnd; uint64 challengeEnd; uint8 status; }",
  "struct Resolution { bytes32 escrowId; bytes32 resolutionHash; bytes32 artifactHash; address recipient; uint8 outcome; }",
  "function token() view returns (address)",
  "function fund(bytes32 manifest, uint128 reward, address primary, address backup, uint64 submissionEnd, uint64 reviewSeconds, uint64 challengeSeconds) returns (bytes32)",
  "function getEscrow(bytes32 id) view returns (Escrow)",
  "function settle(Resolution decision, uint8 v, bytes32 r, bytes32 s)",
  "function refundAfterReviewerTimeout(bytes32 id)",
  "function VERSION() view returns (string)",
  "event Funded(bytes32 indexed escrowId, address indexed sponsor, bytes32 indexed manifest, uint128 reward)",
  "event Settled(bytes32 indexed escrowId, uint8 status, address recipient, bytes32 resolutionHash, bytes32 artifactHash)",
]);

/** Generation 3: the lane (1 objective, 2 judgment) is bound at funding and returned by getEscrow. */
export const competitionAbiV3 = parseAbi([
  "struct Escrow { address sponsor; bytes32 manifest; uint128 reward; address primary; address backup; uint64 submissionEnd; uint64 challengeEnd; uint8 lane; uint8 status; }",
  "struct Resolution { bytes32 escrowId; bytes32 resolutionHash; bytes32 artifactHash; address recipient; uint8 outcome; }",
  "function token() view returns (address)",
  "function fund(bytes32 manifest, uint128 reward, address primary, address backup, uint64 submissionEnd, uint64 reviewSeconds, uint64 challengeSeconds, uint8 lane) returns (bytes32)",
  "function getEscrow(bytes32 id) view returns (Escrow)",
  "function settle(Resolution decision, uint8 v, bytes32 r, bytes32 s)",
  "function refundAfterAuthorizationTimeout(bytes32 id)",
  "function VERSION() view returns (string)",
  "event Funded(bytes32 indexed escrowId, address indexed sponsor, bytes32 indexed manifest, uint128 reward)",
  "event Settled(bytes32 indexed escrowId, uint8 status, address recipient, bytes32 resolutionHash, bytes32 artifactHash)",
]);

/** Generation 4: outcomes can be announced (`propose`) and executed after a wait, or released by sponsor and attestor together. */
export const competitionAbiV4 = parseAbi([
  "struct Terms { bytes32 manifest; uint128 reward; address primary; address backup; address attestor; uint64 submissionEnd; uint64 reviewSeconds; uint64 challengeSeconds; uint8 lane; bool exclusive; }",
  "struct Escrow { address sponsor; bytes32 manifest; uint128 reward; address primary; address backup; address attestor; uint64 submissionEnd; uint64 challengeEnd; uint8 lane; bool exclusive; bool attestorRetired; uint8 status; uint64 readyAt; bytes32 proposal; uint64 extendedTo; }",
  "struct Resolution { bytes32 escrowId; bytes32 resolutionHash; bytes32 artifactHash; address recipient; uint8 outcome; }",
  "function token() view returns (address)",
  "function VERSION() view returns (string)",
  "function fund(Terms terms) returns (bytes32)",
  "function getEscrow(bytes32 id) view returns (Escrow)",
  "function settle(Resolution decision, uint8 v, bytes32 r, bytes32 s)",
  "function propose(Resolution decision, uint8 v, bytes32 r, bytes32 s)",
  "function execute(Resolution decision)",
  "function release(Resolution decision, uint8 v, bytes32 r, bytes32 s, uint8 attestorV, bytes32 attestorR, bytes32 attestorS)",
  "function retireAttestor(bytes32 id, uint8 v, bytes32 r, bytes32 s)",
  "function refundAfterTimeout(bytes32 id)",
  "event Funded(bytes32 indexed escrowId, address indexed sponsor, bytes32 indexed manifest, uint128 reward)",
  "event Settled(bytes32 indexed escrowId, uint8 status, address recipient, bytes32 resolutionHash, bytes32 artifactHash)",
  "event Proposed(bytes32 indexed escrowId, address indexed proposer, uint8 outcome, address recipient, bytes32 resolutionHash, bytes32 artifactHash, uint64 readyAt)",
  "event AttestorRetired(bytes32 indexed escrowId, address indexed attestor)",
]);
export const ZERO_ADDRESS = `0x${"0".repeat(40)}` as Address;

/** The on-chain lane code of a committed lane. */
export const LANE_CODES = { objective: 1, judgment: 2 } as const;

/** The disclosed fields of the local generation 2 profile (tests and the local launcher add the contract and token addresses). */
const { label: _label, confirmations: _confirmations, ...localRules } = LEGACY_SETTLEMENT_PROFILES.find(item => item.id === "local-competitive" && item.version === 2)!;
export const testPolicy = localRules;
/** The disclosed fields of the local generation 3 profile, and of the current one (generation 4). */
const { label: _labelV3, confirmations: _confirmationsV3, ...localRulesV3 } = LEGACY_SETTLEMENT_PROFILES.find(item => item.id === "local-competitive" && item.version === 3)!;
export const testPolicyV3 = localRulesV3;
const { label: _labelV4, confirmations: _confirmationsV4, ...localRulesV4 } = SETTLEMENT_PROFILES[0];
export const testPolicyV4 = localRulesV4;

/** Whether this build can settle under a committed profile: registered, with exactly the disclosed rule texts and schedule. */
export function settlementEnabled(profile: { id: string; version: number; chainId: number; payoutRule?: string; refundRule?: string; escalationRule?: string; recoveryHours?: number }) {
  const registered = registeredProfile(profile);
  return Boolean(registered && registered.payoutRule === profile.payoutRule && registered.refundRule === profile.refundRule
    && registered.escalationRule === profile.escalationRule && ("recoveryHours" in registered ? registered.recoveryHours : undefined) === profile.recoveryHours);
}

/** The deployment setting (VECTOR_COMPETITIVE_SETTLEMENT_PROFILE) for a registered profile at the given addresses. */
export function profileSetting(profile: { id: string; version: number; chainId: number }, contractAddress: string, tokenAddress: string, attestor?: string) {
  return JSON.stringify({ id: profile.id, version: profile.version, chainId: profile.chainId, contractAddress, tokenAddress, ...(attestor ? { attestor } : {}) });
}

export function fundingKey(wallet: Address, digest: string): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [wallet, `0x${digest}`]));
}

/** A settlement profile as committed in a manifest: current (generation 4) or legacy. `attestor` is null when the deployment has none. */
export interface Profile { id: string; version: number; chainId: number; label?: string; contractAddress: string; tokenAddress: string;
  payoutRule: string; refundRule: string; escalationRule: string; recoveryHours?: number; attestor?: string | null }
export interface FundingRecord {
  sponsor: Address;
  /** The reviewers' wallets; both null in an agreement without reviewers. */
  primary: Address | null;
  backup: Address | null;
  escrowKey: Hex;
}

export interface MarketTask {
  id: string;
  ownerId: string;
  draft: AgreementDraft;
  digest: string;
  profile: Profile;
  /** Committed provisional policies; null for agreements committed before policies were recorded. */
  policies: Policies | null;
  /** How the original repository did in the agreement's own checks; null when none of them runs commands. */
  setupCheck?: ReturnType<typeof sealedBaseline> | null;
  /** For a follow-up task: which materials are accepted work of an earlier one. */
  continues?: Omit<Continuation, "title"> | null;
  state: "committed" | "abandoned";
  sponsor: Address | null;
  primary: Address | null;
  backup: Address | null;
  escrowKey: Hex | null;
  /** Whether the final resolution is frozen. From then on nobody can take part, submit or contest. */
  resolved?: boolean;
}

/**
 * A committed task's schedule terms as one draft object: the stored draft plus `recoveryHours` from the committed settlement
 * profile, when it has one. `t` is the task alias; the manifest is looked up by task ID.
 */
export const committedDraft = (t = "t") => `(${t}.draft || coalesce((SELECT jsonb_build_object('recoveryHours', convert_from(mx.content, 'UTF8')::jsonb->'settlement'->'recoveryHours')
  FROM vector_competitive_manifests mx WHERE mx.task_id = ${t}.id AND convert_from(mx.content, 'UTF8')::jsonb->'settlement' ? 'recoveryHours'), '{}'::jsonb))`;

export const marketColumns = `t.id, t.owner_id AS "ownerId", ${committedDraft()} AS draft, m.digest, t.state,
  convert_from(m.content, 'UTF8')::jsonb->'settlement' AS profile, convert_from(m.content, 'UTF8')::jsonb->'policies' AS policies,
  convert_from(m.content, 'UTF8')::jsonb->'setupCheck' AS "setupCheck", convert_from(m.content, 'UTF8')::jsonb->'continues' AS continues,
  f.sponsor, f.primary_wallet AS "primary", f.backup_wallet AS backup, f.escrow_key AS "escrowKey",
  EXISTS (SELECT FROM vector_competitive_resolutions rx WHERE rx.task_id = t.id) AS resolved`;
export const marketTables = `vector_competitive_tasks t JOIN vector_competitive_manifests m ON m.task_id = t.id
  LEFT JOIN vector_competitive_funding f ON f.task_id = t.id`;

export function fundingRecord(task: MarketTask): FundingRecord | null {
  const { sponsor, primary, backup, escrowKey } = task;
  return sponsor && escrowKey && Boolean(primary) === Boolean(backup) ? { sponsor, primary, backup, escrowKey } : null;
}

export { chainTimes } from "./lifecycle.ts";

/**
 * A client for the committed profile's chain. Local profiles need a loopback RPC, or the deployment's hosted test
 * chain (VECTOR_LOCAL_CHAIN_HOST). Base Sepolia needs HTTPS, or a loopback RPC for a local simulation of chain 84532.
 * The RPC URL may carry a provider key; it is never logged or returned.
 */
export function competitionRpc(profile: Profile) {
  if (!settlementEnabled(profile)) throw new PilotError(409, "The committed policy has no enabled competitive escrow deployment.");
  let rpc: URL;
  try { rpc = new URL(process.env.VECTOR_COMPETITIVE_RPC_URL ?? ""); }
  catch { throw new PilotError(503, "Configure the competitive chain RPC."); }
  const problem = rpcProblem(rpc, profile.chainId);
  if (problem) throw new PilotError(503, `The competitive chain RPC ${problem}`);
  const chain = profile.chainId === 31337 ? foundry : baseSepolia;
  return createPublicClient({ chain, transport: http(rpc.href, { timeout: profile.chainId === 31337 ? 2000 : 8000, retryCount: 0 }), cacheTime: 0 });
}
