import { encodeFunctionData, parseSignature, verifyTypedData, type Address, type Hex } from "viem";
import type { PoolClient } from "pg";
import { PilotError } from "../pilot-server/errors.ts";
import { object, onlyKeys } from "../pilot-server/validation.ts";
import { competitionAbi, competitionRpc, observeChain, type MarketTask } from "./funding.ts";
import { marketTask } from "./marketplace.ts";
import { day, readResolution, requireActiveReviewer, reviewClock, type ResolutionDocument } from "./review.ts";
import { transaction } from "./service.ts";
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
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, id);
    const { stage, challengeEnd } = await reviewClock(client, task);
    await requireActiveReviewer(client, task, accounts, actor.id, stage);
    const resolution = await readResolution(client, id);
    if (!resolution || !task.escrowKey) throw unavailable();
    const expected = stage === "primary" ? task.primary! : task.backup!;
    const latest = await competitionRpc(task.profile).getBlock().catch(() => { throw new PilotError(503, "Could not verify the current signing window."); });
    const expires = challengeEnd + (stage === "primary" ? day : day * BigInt(2));
    if (latest.timestamp >= expires) throw new PilotError(409, "The signing window ended. Refresh settlement status.");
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

type ChainEvent = { txHash: Hex; blockHash: Hex; blockNumber: string; logIndex: number; event: string; content: object };

async function readEvents(task: MarketTask, fundingStatus: number, height: bigint, blockHash: Hex) {
  try {
    const rpc = competitionRpc(task.profile);
    const address = task.profile.contractAddress as Address;
    const args = { escrowId: task.escrowKey! };
    const query = { address, abi: competitionAbi, args, fromBlock: BigInt(0), toBlock: height, strict: true } as const;
    const [opened, closed] = await Promise.all([
      rpc.getContractEvents({ ...query, eventName: "Funded" }), rpc.getContractEvents({ ...query, eventName: "Settled" }),
    ]);
    if ((await rpc.getBlock({ blockNumber: height })).hash !== blockHash) throw new Error("Observed branch changed");
    const entries: ChainEvent[] = [];
    for (const log of opened) {
      if (fundingStatus && log.args.sponsor.toLowerCase() === task.sponsor && log.args.manifest === `0x${task.digest}`
        && log.args.reward === BigInt(task.draft.rewardAtomic!)) {
        entries.push({ txHash: log.transactionHash, blockHash: log.blockHash, logIndex: log.logIndex, blockNumber: log.blockNumber.toString(),
          event: "funded", content: { manifestHash: task.digest, sponsor: task.sponsor, rewardAtomic: task.draft.rewardAtomic, asset: task.profile.tokenAddress } });
      }
    }
    for (const log of closed) {
      const event = [null, null, "paid", "refunded", "unresolved"][log.args.status];
      if (event && fundingStatus === log.args.status && entries.length === 1) {
        entries.push({ txHash: log.transactionHash, blockHash: log.blockHash, logIndex: log.logIndex, blockNumber: log.blockNumber.toString(), event,
          content: { recipient: log.args.recipient.toLowerCase(), resolutionHash: log.args.resolutionHash.slice(2), artifactHash: log.args.artifactHash.slice(2) } });
      }
    }
    return entries;
  } catch { throw new PilotError(503, "The chain receipt could not be reconciled. Refresh after the chain is available."); }
}

async function reconcile(client: PoolClient, task: MarketTask) {
  const observation = await observeChain(client, task);
  const resolution = await readResolution(client, task.id);
  const events = observation?.status ? await readEvents(task, observation.status, observation.block, observation.hash) : [];
  for (const entry of events) await client.query(`INSERT INTO vector_competitive_settlement_receipts (task_id,tx_hash,block_hash,block_number,event_index,event,content)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [task.id, entry.txHash, entry.blockHash, entry.blockNumber, entry.logIndex, entry.event, JSON.stringify(entry.content)]);
  const expected = resolution && resolutionTypedData(task.profile, resolution.document, resolution.digest).message;
  const terminal = events[1];
  const evidence = terminal?.content as { recipient: string; resolutionHash: string; artifactHash: string } | undefined;
  const matched = expected && evidence && evidence.resolutionHash === expected.resolutionHash.slice(2)
    && evidence.artifactHash === expected.artifactHash.slice(2) && evidence.recipient === expected.recipient
    && terminal.event === (expected.outcome === 1 ? "paid" : "refunded");
  const status = !observation?.status ? "awaiting-confirmation" : observation.status === 1 && events.length ? "confirmed"
    : terminal?.event === "unresolved" ? "unresolved" : matched ? terminal.event : "unrecognized-chain-record";
  const { rows: history } = await client.query(`SELECT tx_hash AS "txHash", block_hash AS "blockHash", block_number AS "blockNumber",
    event_index AS "logIndex", event, content, observed_at AS "observedAt" FROM vector_competitive_settlement_receipts WHERE task_id = $1 ORDER BY observed_at,event_index`, [task.id]);
  return { status, events, history, resolutionHash: resolution?.digest ?? null, confirmations: 2 };
}

export function settlementStatus(taskId: string, token: string, human: boolean) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, taskId);
    const participant = await client.query("SELECT FROM vector_competitive_submissions WHERE task_id = $1 AND operator_id = $2", [taskId, actor.id]);
    if (!participant.rowCount && !(human && (task.ownerId === actor.id || await appointedReviewer(client, task, accounts, actor.id)))) throw missing();
    return reconcile(client, task);
  }, "submissions:read");
}
