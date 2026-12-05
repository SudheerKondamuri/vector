import { createPublicClient, encodeAbiParameters, http, keccak256, parseAbi, type Address, type Hex } from "viem";
import { foundry } from "viem/chains";
import { PilotError } from "../platform/errors.ts";
import { settlementProfile } from "./validation.ts";
import type { AgreementDraft } from "./types.ts";

export const competitionAbi = parseAbi([
  "struct Escrow { address sponsor; bytes32 manifest; uint128 reward; address primary; address backup; uint64 submissionEnd; uint64 challengeEnd; uint8 status; }",
  "struct Resolution { bytes32 escrowId; bytes32 resolutionHash; bytes32 artifactHash; address recipient; uint8 outcome; }",
  "function token() view returns (address)",
  "function fund(bytes32 manifest, uint128 reward, address primary, address backup, uint64 submissionEnd, uint64 reviewSeconds, uint64 challengeSeconds) returns (bytes32)",
  "function getEscrow(bytes32 id) view returns (Escrow)",
  "function settle(Resolution decision, uint8 v, bytes32 r, bytes32 s)",
  "function recoverUnresolved(bytes32 id)",
  "event Funded(bytes32 indexed escrowId, address indexed sponsor, bytes32 indexed manifest, uint128 reward)",
  "event Settled(bytes32 indexed escrowId, uint8 status, address recipient, bytes32 resolutionHash, bytes32 artifactHash)",
]);

export const testPolicy = {
  id: "local-competitive-v1", version: 1, chainId: 31337,
  payoutRule: "The active independent reviewer signs the final winner and committed payout wallet after challenges close.",
  refundRule: "The active independent reviewer signs a refund only after a final no-eligible-submission resolution.",
  escalationRule: "Primary signs for 24 hours, then backup for 24 hours. After 30 further days anyone may return unadjudicated fixture funds to the sponsor as Unresolved.",
} as const;

export function localCompetitionProfile(profile: { id: string; version: number; chainId: number }) {
  return profile.id === testPolicy.id && profile.version === testPolicy.version && profile.chainId === testPolicy.chainId;
}

export function fundingKey(wallet: Address, digest: string): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [wallet, `0x${digest}`]));
}

export type Profile = NonNullable<ReturnType<typeof settlementProfile>>;
export interface FundingRecord {
  sponsor: Address;
  primary: Address;
  backup: Address;
  escrowKey: Hex;
}

export interface MarketTask {
  id: string;
  ownerId: string;
  draft: AgreementDraft;
  digest: string;
  profile: Profile;
  state: "committed" | "abandoned";
  sponsor: Address | null;
  primary: Address | null;
  backup: Address | null;
  escrowKey: Hex | null;
}

export const marketColumns = `t.id, t.owner_id AS "ownerId", t.draft, m.digest, t.state,
  convert_from(m.content, 'UTF8')::jsonb->'settlement' AS profile,
  f.sponsor, f.primary_wallet AS "primary", f.backup_wallet AS backup, f.escrow_key AS "escrowKey"`;
export const marketTables = `vector_competitive_tasks t JOIN vector_competitive_manifests m ON m.task_id = t.id
  LEFT JOIN vector_competitive_funding f ON f.task_id = t.id`;

export function fundingRecord(task: MarketTask): FundingRecord | null {
  const { sponsor, primary, backup, escrowKey } = task;
  return sponsor && primary && backup && escrowKey ? { sponsor, primary, backup, escrowKey } : null;
}

export { chainTimes } from "./lifecycle.ts";

export function competitionRpc(profile: Profile) {
  if (!localCompetitionProfile(profile) || Object.entries(testPolicy).some(([key, value]) => profile[key as keyof typeof testPolicy] !== value)) {
    throw new PilotError(409, "The committed policy has no enabled competitive escrow deployment.");
  }
  let rpc: URL;
  try { rpc = new URL(process.env.VECTOR_COMPETITIVE_RPC_URL ?? ""); }
  catch { throw new PilotError(503, "Configure the disposable competitive chain RPC."); }
  if (rpc.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(rpc.hostname) || rpc.username || rpc.password) {
    throw new PilotError(503, "The fixture escrow requires a loopback chain RPC.");
  }
  return createPublicClient({ chain: foundry, transport: http(rpc.href, { timeout: 2000, retryCount: 0 }), cacheTime: 0 });
}
