/**
 * A loopback JSON-RPC endpoint that answers exactly the calls Vector's competitive chain code makes: chain ID, head and
 * block reads, the escrow's `token()` and `getEscrow()`, ERC-20 `allowance` / `balanceOf`, ether balances, and `eth_getLogs` for the
 * escrow's Funded and Settled events, and the escrow's identity: `eth_getCode` serves the registered generation-2 runtime
 * constructed with `token` (or `code` when a test sets it) and `VERSION()` answers `version`. Block timestamps follow `clock + number`, so tests move the chain clock by
 * setting `clock`; `branch` changes every block hash, as a reorganization would; `failing` answers every call with a
 * JSON-RPC error, as an unavailable node would.
 */
import { createServer, type Server } from "node:http";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, erc20Abi, keccak256, toHex, type Hex } from "viem";
import type pg from "pg";
import { chainTimes, competitionAbi, competitionAbiV3, competitionAbiV4, testPolicy, testPolicyV3, testPolicyV4 } from "../../lib/competitive/funding";
import escrowCode from "../../lib/competitive/escrow-code.json";

/** A registered escrow generation's runtime as deployed with `token` (immutable slots filled; no metadata trailer). */
export function registeredRuntime(token: Hex, generationNumber: 1 | 2 | 3 | 4 = 2): Hex {
  const generation = escrowCode.generations.find(item => item.generation === generationNumber)!;
  let code = generation.runtime;
  const slot = token.slice(2).toLowerCase().padStart(64, "0");
  for (const { start, length } of generation.immutables) code = code.slice(0, start * 2) + slot + code.slice((start + length) * 2);
  return `0x${code}`;
}

export const stubContract = `0x${"c1".repeat(20)}` as const;
/** A second escrow address that always serves generation 4, as after an upgrade that deploys a new contract beside the old one. */
export const stubContractCurrent = `0x${"c3".repeat(20)}` as const;
export const stubToken = `0x${"7e".repeat(20)}` as const;
/** The local fixture settlement profile, pointing at the stub's escrow and token. */
export const stubProfile = { ...testPolicy, contractAddress: stubContract, tokenAddress: stubToken };
/** The previous local profile (escrow generation 3). Set `chain.generation = 3` to serve generation 3 to it. */
export const stubProfileV3 = { ...testPolicyV3, contractAddress: stubContract, tokenAddress: stubToken };
/** The current local profile (escrow generation 4) without an attestor. Call `chain.useGeneration4()` to serve generation 4 to it. */
export const stubProfileV4 = { ...testPolicyV4, contractAddress: stubContract, tokenAddress: stubToken };
/** `lane` is read from generation 3 on (1 objective, 2 judgment); the fields after it only by generation 4. */
export type StubEscrow = { sponsor: Hex; manifest: Hex; reward: bigint; primary: Hex; backup: Hex; submissionEnd: bigint; challengeEnd: bigint; status: number; lane?: number;
  attestor?: Hex; exclusive?: boolean; attestorRetired?: boolean; readyAt?: bigint; proposal?: Hex; extendedTo?: bigint };
type Log = { escrow: Hex; block: bigint; topics: Hex[]; data: Hex; event: "Funded" | "Settled" | "Proposed" | "AttestorRetired" };
const zeroAddress = `0x${"0".repeat(40)}` as Hex;
const zeroHash = `0x${"0".repeat(64)}` as Hex;

export class StubChain {
  server!: Server;
  url = "";
  head = BigInt(100);
  branch = 0;
  clock = BigInt(1_800_000_000);
  chainId = 31337;
  token: Hex = stubToken;
  failing = false;
  /** Deployed escrow code override; null serves the registered runtime for `token`. */
  code: Hex | null = null;
  version = "vector-competition-escrow/2";
  /** The escrow generation served: its runtime code, VERSION and getEscrow layout. */
  generation: 2 | 3 | 4 = 2;
  /** Serves generation 3 (code, VERSION and getEscrow with the lane). */
  useGeneration3() { this.generation = 3; this.version = "vector-competition-escrow/3"; }
  /** Serves generation 4 (attestor, announcements and optional reviewers as well). */
  useGeneration4() { this.generation = 4; this.version = "vector-competition-escrow/4"; }
  escrows = new Map<string, StubEscrow>();
  /** ERC-20 allowances keyed by `owner:spender` (lower case). */
  allowances = new Map<string, bigint>();
  /** Token balances by address (lower case), and ether. An address that is in neither has plenty of both. */
  balances = new Map<string, bigint>();
  ether = new Map<string, bigint>();
  logs: Log[] = [];
  ranges: [bigint, bigint][] = [];
  calls: string[] = [];

  hash(number: bigint) { return keccak256(toHex(`${this.branch}:${number}`)); }
  block(number: bigint) {
    return { number: toHex(number), hash: this.hash(number), parentHash: this.hash(number - BigInt(1)), timestamp: toHex(this.clock + number),
      nonce: "0x0000000000000000", difficulty: "0x0", gasLimit: "0x1c9c380", gasUsed: "0x0", miner: zeroAddress, extraData: "0x",
      logsBloom: `0x${"0".repeat(512)}`, transactionsRoot: this.hash(number), stateRoot: this.hash(number), receiptsRoot: this.hash(number),
      sha3Uncles: this.hash(number), size: "0x1", totalDifficulty: "0x0", transactions: [], uncles: [], baseFeePerGas: "0x1", mixHash: this.hash(number) };
  }
  /** The timestamp of the confirmed block (one below the head), which Vector treats as the chain's current time. */
  confirmedTime() { return this.clock + this.head - BigInt(1); }
  /** Sets `clock` so that the confirmed block's timestamp is `seconds`. */
  at(seconds: bigint) { this.clock = seconds - this.head + BigInt(1); }

  async start() {
    this.server = createServer((request, response) => {
      let body = "";
      request.on("data", chunk => { body += chunk; });
      request.on("end", () => {
        const message = JSON.parse(body);
        const answer = (item: { id: number; method: string; params: unknown[] }) => {
          if (this.failing) return { jsonrpc: "2.0", id: item.id, error: { code: -32000, message: "stub chain unavailable" } };
          try { return { jsonrpc: "2.0", id: item.id, result: this.answer(item.method, item.params) }; }
          catch (error) { return { jsonrpc: "2.0", id: item.id, error: { code: -32601, message: (error as Error).message } }; }
        };
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(Array.isArray(message) ? message.map(answer) : answer(message)));
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    return this.url;
  }
  stop() { return new Promise<void>(resolve => this.server.close(() => resolve())); }

  reset() {
    this.head = BigInt(100); this.branch = 0; this.clock = BigInt(1_800_000_000); this.chainId = 31337; this.token = stubToken; this.failing = false;
    this.code = null; this.version = "vector-competition-escrow/2"; this.generation = 2;
    this.ranges = []; this.calls = [];
  }

  answer(method: string, params: unknown[]) {
    this.calls.push(method);
    if (method === "eth_chainId") return toHex(this.chainId);
    if (method === "eth_blockNumber") return toHex(this.head);
    if (method === "eth_getBalance") return toHex(this.ether.get((params[0] as string).toLowerCase()) ?? BigInt(10) ** BigInt(18));
    if (method === "eth_getCode") {
      const address = (params[0] as string).toLowerCase();
      return address === stubContract ? (this.code ?? registeredRuntime(this.token, this.generation)) : address === stubContractCurrent ? registeredRuntime(this.token, 4) : "0x";
    }
    if (method === "eth_getBlockByNumber") {
      // Like a real node: there is no block above the head.
      const number = params[0] === "latest" ? this.head : BigInt(params[0] as string);
      return number > this.head ? null : this.block(number);
    }
    if (method === "eth_call") {
      const { data, to } = params[0] as { data: Hex; to?: string };
      const generation = to?.toLowerCase() === stubContractCurrent ? 4 : this.generation;
      let competition: ReturnType<typeof decodeFunctionData<typeof competitionAbi>> | null = null;
      try { competition = decodeFunctionData({ abi: competitionAbi, data }); } catch { competition = null; }
      if (competition?.functionName === "VERSION") return encodeFunctionResult({ abi: competitionAbi, functionName: "VERSION", result: generation === this.generation ? this.version : `vector-competition-escrow/${generation}` });
      if (competition?.functionName === "token") return encodeFunctionResult({ abi: competitionAbi, functionName: "token", result: this.token });
      if (competition?.functionName === "getEscrow") {
        const escrow = this.escrows.get((competition.args![0] as string).toLowerCase());
        const { lane = 0, attestor = zeroAddress, exclusive = false, attestorRetired = false, readyAt = BigInt(0), proposal = zeroHash, extendedTo = BigInt(0), ...record } = escrow ?? { sponsor: zeroAddress, manifest: zeroHash, reward: BigInt(0),
          primary: zeroAddress, backup: zeroAddress, submissionEnd: BigInt(0), challengeEnd: BigInt(0), status: 0 };
        return generation === 4
          ? encodeFunctionResult({ abi: competitionAbiV4, functionName: "getEscrow", result: { ...record, lane, attestor, exclusive, attestorRetired, readyAt, proposal, extendedTo } })
          : generation === 3
          ? encodeFunctionResult({ abi: competitionAbiV3, functionName: "getEscrow", result: { ...record, lane } })
          : encodeFunctionResult({ abi: competitionAbi, functionName: "getEscrow", result: record });
      }
      const erc20 = decodeFunctionData({ abi: erc20Abi, data });
      if (erc20.functionName === "allowance") {
        const [owner, spender] = erc20.args as [Hex, Hex];
        return encodeFunctionResult({ abi: erc20Abi, functionName: "allowance", result: this.allowances.get(`${owner}:${spender}`.toLowerCase()) ?? BigInt(0) });
      }
      if (erc20.functionName === "balanceOf") {
        return encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result: this.balances.get((erc20.args![0] as string).toLowerCase()) ?? BigInt(10) ** BigInt(18) });
      }
      throw new Error(`Unexpected eth_call ${erc20.functionName}`);
    }
    if (method === "eth_getLogs") {
      const filter = params[0] as { fromBlock: Hex; toBlock: Hex; topics: (Hex | null)[] };
      const from = BigInt(filter.fromBlock), to = BigInt(filter.toBlock);
      this.ranges.push([from, to]);
      return this.logs.filter(log => log.block >= from && log.block <= to && log.topics[0] === filter.topics[0] && log.topics[1] === filter.topics[1])
        .map((log, index) => ({ address: stubContract, topics: log.topics, data: log.data, blockNumber: toHex(log.block), blockHash: this.hash(log.block),
          transactionHash: keccak256(toHex(`tx:${log.event}:${log.escrow}:${log.block}`)), transactionIndex: "0x0", logIndex: toHex(index), removed: false }));
    }
    throw new Error(`Unexpected RPC ${method}`);
  }

  funded(escrow: Hex, record: StubEscrow, block: bigint) {
    this.logs.push({ escrow, block, event: "Funded", data: encodeAbiParameters([{ type: "uint128" }], [record.reward]),
      topics: encodeEventTopics({ abi: competitionAbi, eventName: "Funded", args: { escrowId: escrow, sponsor: record.sponsor, manifest: record.manifest } }) as Hex[] });
  }

  settled(escrow: Hex, status: number, block: bigint, detail: { recipient?: Hex; resolutionHash?: Hex; artifactHash?: Hex } = {}) {
    this.logs.push({ escrow, block, event: "Settled", data: encodeAbiParameters([{ type: "uint8" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }],
      [status, detail.recipient ?? `0x${"a1".repeat(20)}`, detail.resolutionHash ?? zeroHash, detail.artifactHash ?? zeroHash]),
    topics: encodeEventTopics({ abi: competitionAbi, eventName: "Settled", args: { escrowId: escrow } }) as Hex[] });
  }
}

/** What generation 4 emits for an announcement, and the change it makes to the escrow. */
export function announceOutcome(chain: StubChain, escrow: Hex, by: Hex, proposal: Hex, readyAt: bigint, block: bigint, detail: { outcome?: number; recipient?: Hex; resolutionHash?: Hex; artifactHash?: Hex } = {}) {
  Object.assign(chain.escrows.get(escrow)!, { readyAt, proposal });
  chain.logs.push({ escrow, block, event: "Proposed", data: encodeAbiParameters([{ type: "uint8" }, { type: "address" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint64" }],
    [detail.outcome ?? 1, detail.recipient ?? `0x${"a1".repeat(20)}`, detail.resolutionHash ?? zeroHash, detail.artifactHash ?? zeroHash, readyAt]),
  topics: encodeEventTopics({ abi: competitionAbiV4, eventName: "Proposed", args: { escrowId: escrow, proposer: by } }) as Hex[] });
}

/** What generation 4 emits when the attestor withdraws, and the change it makes to the escrow. */
export function retireAttestor(chain: StubChain, escrow: Hex, block: bigint, extendedTo = BigInt(0)) {
  const record = chain.escrows.get(escrow)!;
  chain.logs.push({ escrow, block, event: "AttestorRetired", data: "0x", topics: encodeEventTopics({ abi: competitionAbiV4, eventName: "AttestorRetired", args: { escrowId: escrow, attestor: record.attestor! } }) as Hex[] });
  Object.assign(record, { attestorRetired: true, readyAt: BigInt(0), proposal: zeroHash, extendedTo });
}

/** Puts the escrow that exactly matches a seeded task's funding intent on the stub chain, with the given status. */
export async function mirrorEscrow(chain: StubChain, pool: pg.Pool, task: { id: string; draft: { submissionDeadline: string; reviewHours: number; challengeHours: number; rewardAtomic: string; participation?: { mode?: string } | null } }, status = 1, lane?: number, attestor?: Hex) {
  const { rows: [row] } = await pool.query(`SELECT f.sponsor, f.primary_wallet, f.backup_wallet, f.escrow_key, m.digest FROM vector_competitive_funding f
    JOIN vector_competitive_manifests m USING (task_id) WHERE f.task_id = $1`, [task.id]);
  const { submissionEnd, challengeEnd } = chainTimes(task.draft);
  const record: StubEscrow = { sponsor: row.sponsor, manifest: `0x${row.digest}`, reward: BigInt(task.draft.rewardAtomic), primary: row.primary_wallet ?? zeroAddress,
    backup: row.backup_wallet ?? zeroAddress, submissionEnd, challengeEnd, status, ...(lane === undefined ? {} : { lane }),
    attestor: attestor?.toLowerCase() as Hex | undefined, exclusive: (task.draft.participation?.mode ?? "open") !== "open" };
  chain.escrows.set(row.escrow_key, record);
  return { escrow: row.escrow_key as Hex, record, submissionEnd, challengeEnd };
}
