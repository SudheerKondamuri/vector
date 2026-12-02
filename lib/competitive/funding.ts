import { createPublicClient, encodeAbiParameters, http, keccak256, parseAbi, type Address, type Hex } from "viem";
import { foundry } from "viem/chains";
import type { PoolClient } from "pg";
import { PilotError } from "../pilot-server/errors.ts";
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

export function chainTimes(draft: AgreementDraft) {
  const submissionEnd = BigInt(Math.ceil(Date.parse(draft.submissionDeadline!) / 1000));
  const reviewSeconds = BigInt(draft.reviewHours! * 3600);
  const challengeSeconds = BigInt(draft.challengeHours! * 3600);
  return { submissionEnd, reviewSeconds, challengeSeconds, challengeEnd: submissionEnd + reviewSeconds + challengeSeconds };
}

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

export async function inspectChain(task: MarketTask, intent: FundingRecord) {
  const rpc = competitionRpc(task.profile);
  const address = task.profile.contractAddress as Address;
  try {
    if (await rpc.getChainId() !== testPolicy.chainId) throw new Error("Wrong network");
    // Two confirmations including the block that contains the transaction.
    const head = await rpc.getBlockNumber();
    const block = await rpc.getBlock({ blockNumber: head > BigInt(0) ? head - BigInt(1) : BigInt(0) });
    const [record, asset] = await Promise.all([
      rpc.readContract({ address, abi: competitionAbi, functionName: "getEscrow", args: [intent.escrowKey], blockNumber: block.number }),
      rpc.readContract({ address, abi: competitionAbi, functionName: "token", blockNumber: block.number }),
    ]);
    if ((await rpc.getBlock({ blockNumber: block.number })).hash !== block.hash) throw new Error("Chain changed during observation");
    if (asset.toLowerCase() !== task.profile.tokenAddress) throw new Error("Wrong escrow token");
    if (record.status === 0) return { status: 0, recorded: false, block: block.number, hash: block.hash, timestamp: block.timestamp };
    const { submissionEnd, challengeEnd } = chainTimes(task.draft);
    const matches = record.sponsor.toLowerCase() === intent.sponsor && record.manifest === `0x${task.digest}`
      && record.reward === BigInt(task.draft.rewardAtomic!) && record.primary.toLowerCase() === intent.primary
      && record.backup.toLowerCase() === intent.backup && record.submissionEnd === submissionEnd && record.challengeEnd === challengeEnd;
    return { status: matches ? record.status : 0, recorded: true, block: block.number, hash: block.hash, timestamp: block.timestamp };
  } catch { throw new PilotError(503, "Competitive chain confirmation is temporarily unavailable."); }
}

export async function observeChain(client: PoolClient, task: MarketTask) {
  const intent = fundingRecord(task);
  if (!intent) return null;
  const observation = await inspectChain(task, intent);
  const { rows: [previous] } = await client.query<{ status: number; block_hash: string }>(
    "SELECT status, block_hash FROM vector_competitive_chain_observations WHERE task_id = $1 ORDER BY id DESC LIMIT 1", [task.id],
  );
  if (previous?.status !== observation.status || previous.block_hash !== observation.hash) {
    await client.query("INSERT INTO vector_competitive_chain_observations (task_id, status, block_number, block_hash) VALUES ($1, $2, $3, $4)",
      [task.id, observation.status, observation.block.toString(), observation.hash]);
  }
  return observation;
}

export async function observeFunding(client: PoolClient, task: MarketTask) {
  return (await observeChain(client, task))?.status ?? 0;
}
