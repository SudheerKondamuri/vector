import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { decodeFunctionData, encodeFunctionResult, keccak256, toHex, type Hex } from "viem";
import { competitionAbi, testPolicy, type MarketTask } from "../../lib/competitive/funding";
import { inspectTasks, observationTicket, settleObservations, type Observation } from "../../lib/competitive/observation";
import { admit } from "../../lib/competitive/admission";
import { PilotError } from "../../lib/pilot-server/errors";
import { registeredRuntime } from "../support/stub-chain";
import { getPilotStore, poolFor, sha256 } from "../../lib/pilot-server/store";

const contract = `0x${"c1".repeat(20)}` as const;
const token = `0x${"7e".repeat(20)}` as const;
const wallets = { sponsor: `0x${"a1".repeat(20)}`, primary: `0x${"b2".repeat(20)}`, backup: `0x${"d3".repeat(20)}` } as const;
const profile = { ...testPolicy, contractAddress: contract, tokenAddress: token };
const deadline = "2030-01-01T00:00:00.000Z";
const draft = { title: "Observation fixture", submissionDeadline: deadline, reviewHours: 1, challengeHours: 1, rewardAtomic: "1000", capacity: 2 };
const submissionEnd = BigInt(Date.parse(deadline) / 1000);

/** A loopback JSON-RPC endpoint that answers exactly the calls the competitive observer makes, with controllable latency and branch. */
class StubChain {
  server!: Server;
  calls: string[] = [];
  delayMs = 0;
  head = BigInt(100);
  branch = 0;
  /** When set, the next canonical-hash check reports a different branch, as if a reorganization happened mid-observation. */
  flipOnConfirm = false;
  chainId = 31337;
  escrows = new Map<string, { status: number; reward: bigint }>();
  private blockReads = 0;

  hash(number: bigint) { return keccak256(toHex(`${this.branch}:${number}`)); }

  async start() {
    this.server = createServer((request, response) => {
      let body = "";
      request.on("data", chunk => { body += chunk; });
      request.on("end", async () => {
        const message = JSON.parse(body);
        const result = this.answer(message.method, message.params);
        if (this.delayMs) await delay(this.delayMs);
        if (response.destroyed) return;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      });
    });
    await new Promise<void>(resolve => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  }

  private block(number: bigint) {
    return { number: toHex(number), hash: this.hash(number), parentHash: this.hash(number - BigInt(1)), timestamp: toHex(BigInt(1_900_000_000) + number),
      nonce: "0x0000000000000000", difficulty: "0x0", gasLimit: "0x1c9c380", gasUsed: "0x0", miner: `0x${"0".repeat(40)}`, extraData: "0x",
      logsBloom: `0x${"0".repeat(512)}`, transactionsRoot: this.hash(number), stateRoot: this.hash(number), receiptsRoot: this.hash(number),
      sha3Uncles: this.hash(number), size: "0x1", totalDifficulty: "0x0", transactions: [], uncles: [], baseFeePerGas: "0x1", mixHash: this.hash(number) };
  }

  /** Identity reads (code and VERSION) are counted apart from the observation reads the tests assert on. */
  identityCalls: string[] = [];
  code: Hex | null = null;

  private answer(method: string, params: unknown[]) {
    if (method === "eth_getCode") { this.identityCalls.push("code"); return this.code ?? registeredRuntime(token); }
    if (method === "eth_chainId") { this.calls.push("chainId"); return toHex(this.chainId); }
    if (method === "eth_getBlockByNumber") {
      const tag = params[0] as string;
      const number = tag === "latest" ? this.head : BigInt(tag);
      this.calls.push(tag === "latest" ? "latest" : "block");
      if (tag !== "latest" && this.flipOnConfirm && ++this.blockReads === 2) { this.branch++; }
      return this.block(number);
    }
    if (method === "eth_call") {
      const { data } = params[0] as { data: Hex };
      const call = decodeFunctionData({ abi: competitionAbi, data });
      if (call.functionName === "VERSION") { this.identityCalls.push("VERSION"); return encodeFunctionResult({ abi: competitionAbi, functionName: "VERSION", result: "vector-competition-escrow/2" }); }
      this.calls.push(call.functionName);
      if (call.functionName === "token") return encodeFunctionResult({ abi: competitionAbi, functionName: "token", result: token });
      if (call.functionName === "getEscrow") {
        const record = this.escrows.get((call.args![0] as string).toLowerCase());
        return encodeFunctionResult({ abi: competitionAbi, functionName: "getEscrow", result: {
          sponsor: record ? wallets.sponsor : `0x${"0".repeat(40)}`, manifest: record ? `0x${"ab".repeat(32)}` : `0x${"0".repeat(64)}`,
          reward: record?.reward ?? BigInt(0), primary: record ? wallets.primary : `0x${"0".repeat(40)}`, backup: record ? wallets.backup : `0x${"0".repeat(40)}`,
          submissionEnd: record ? submissionEnd : BigInt(0), challengeEnd: record ? submissionEnd + BigInt(7200) : BigInt(0), status: record?.status ?? 0,
        } });
      }
    }
    throw new Error(`Unexpected RPC ${method}`);
  }

  reset() { this.calls = []; this.identityCalls = []; this.code = null; this.delayMs = 0; this.flipOnConfirm = false; this.blockReads = 0; this.chainId = 31337; }
}

function funded(id = randomUUID()): MarketTask {
  const escrowKey = keccak256(toHex(id));
  return { id, ownerId: "sponsor", draft: draft as MarketTask["draft"], digest: "ab".repeat(32), profile, policies: null, state: "committed",
    sponsor: wallets.sponsor, primary: wallets.primary, backup: wallets.backup, escrowKey };
}

describe("competitive chain observation", () => {
  const chain = new StubChain();
  beforeAll(async () => { vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start()); });
  afterAll(async () => { vi.unstubAllEnvs(); await new Promise(resolve => chain.server.close(resolve)); });
  beforeEach(() => chain.reset());

  it("observes many tasks with one head view, one read per escrow and one branch confirmation", async () => {
    const tasks = Array.from({ length: 6 }, () => funded());
    for (const task of tasks) chain.escrows.set(task.escrowKey!, { status: 1, reward: BigInt(1000) });
    const results = await inspectTasks(tasks, performance.now());
    expect(tasks.map(task => (results.get(task.id) as Observation).status)).toEqual(Array(6).fill(1));
    // chainId + latest + confirmation block + token + one escrow read each + canonical check. The old observer made six calls per task.
    expect(chain.calls.length).toBe(5 + tasks.length);
    expect(chain.calls.filter(call => call === "getEscrow")).toHaveLength(tasks.length);
    const observation = results.get(tasks[0].id) as Observation;
    expect(observation.block).toBe(chain.head - BigInt(1));
    expect(observation.headTimestamp - observation.timestamp).toBe(BigInt(1));
  });

  it("shares in-flight reads between concurrent requests but never reuses work that started before a request's ticket", async () => {
    const task = funded();
    chain.escrows.set(task.escrowKey!, { status: 1, reward: BigInt(1000) });
    chain.delayMs = 150;
    const notBefore = performance.now();
    const results = await Promise.all(Array.from({ length: 10 }, () => inspectTasks([task], notBefore)));
    expect(results.every(result => (result.get(task.id) as Observation).status === 1)).toBe(true);
    expect(chain.calls.length).toBe(6);

    chain.calls = [];
    const earlier = inspectTasks([task], performance.now());
    await delay(20);
    const later = inspectTasks([task], performance.now());
    await Promise.all([earlier, later]);
    expect(chain.calls.filter(call => call === "chainId")).toHaveLength(2);
  });

  it("fails closed when the observed block leaves the canonical chain during the reads", async () => {
    const task = funded();
    chain.escrows.set(task.escrowKey!, { status: 1, reward: BigInt(1000) });
    chain.flipOnConfirm = true;
    const result = (await inspectTasks([task], performance.now())).get(task.id);
    expect(result).toBeInstanceOf(PilotError);
    expect((result as PilotError).status).toBe(503);
  });

  it("reports a slow RPC as unavailable within the client timeout and never as an unfunded or closed task", async () => {
    const task = funded();
    chain.escrows.set(task.escrowKey!, { status: 1, reward: BigInt(1000) });
    chain.delayMs = 2600;
    const started = performance.now();
    const result = (await inspectTasks([task], started)).get(task.id) as PilotError;
    expect(result.status).toBe(503);
    expect(performance.now() - started).toBeLessThan(2500);
  }, 10_000);

  it("treats a deposit that does not match the committed terms as unfunded, and a wrong network as unavailable", async () => {
    const task = funded();
    chain.escrows.set(task.escrowKey!, { status: 1, reward: BigInt(999) });
    expect(((await inspectTasks([task], performance.now())).get(task.id) as Observation)).toMatchObject({ status: 0, recorded: true });
    chain.chainId = 1;
    expect(((await inspectTasks([task], performance.now())).get(task.id) as PilotError).status).toBe(503);
  });

  it("refuses an escrow whose deployed code is not the registered contract, and verifies identity once per deployment", async () => {
    // A second escrow address is a separate deployment, so its identity has not been checked by the tests above.
    const task = { ...funded(), profile: { ...profile, contractAddress: `0x${"c2".repeat(20)}` } };
    chain.escrows.set(task.escrowKey!, { status: 1, reward: BigInt(1000) });
    const registered = registeredRuntime(token);
    chain.code = `${registered.slice(0, 40)}${registered[40] === "0" ? "1" : "0"}${registered.slice(41)}` as Hex;
    const refused = (await inspectTasks([task], performance.now())).get(task.id);
    expect(refused).toBeInstanceOf(PilotError);
    expect(refused).toMatchObject({ status: 503, code: "escrow-mismatch" });
    chain.code = "0x";
    expect((await inspectTasks([task], performance.now())).get(task.id)).toMatchObject({ code: "escrow-mismatch" });
    // A mismatch is never cached: once the address holds the registered code it is accepted, then checked only once.
    chain.code = null;
    chain.identityCalls = [];
    expect(((await inspectTasks([task], performance.now())).get(task.id) as Observation).status).toBe(1);
    await inspectTasks([task], performance.now());
    expect(chain.identityCalls).toEqual(["code", "VERSION"]);
  });
});

const url = process.env.VECTOR_COMPETITIVE_TEST_DATABASE_URL;

describe.skipIf(!url)("competitive observation ordering and rate limits on PostgreSQL", () => {
  const schema = `obs_${randomUUID().replaceAll("-", "")}`;
  let database: string;
  let pool: pg.Pool;
  const people = ["operator-one", "operator-two"].map(id => ({ id, session: randomBytes(32).toString("base64url"), credential: `vec_ext_${randomBytes(32).toString("base64url")}` }));

  beforeAll(async () => {
    const target = new URL(url!);
    if (!["postgresql:", "postgres:"].includes(target.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
      || !/^\/vector_[a-z0-9_]*test$/.test(target.pathname) || target.search) throw new Error("Use a disposable loopback vector_*test database.");
    const setup = new pg.Client({ connectionString: url });
    await setup.connect();
    try { await setup.query(`CREATE SCHEMA ${schema}`); } finally { await setup.end(); }
    target.searchParams.set("options", `-c search_path=${schema}`);
    database = target.toString();
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    pool = poolFor(database);
    for (const file of (await readdir(join("db", "migrations"))).filter(name => /^\d+_.+\.sql$/.test(name)).sort()) {
      await pool.query(await readFile(join("db", "migrations", file), "utf8"));
    }
    const now = new Date().toISOString();
    await getPilotStore().mutate(state => {
      for (const person of people) {
        state.users.push({ id: person.id, email: `${person.id}@example.test`, name: person.id, role: "member", emailVerifiedAt: now, createdAt: now,
          passwordHash: `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}` });
        state.sessions.push({ userId: person.id, tokenHash: sha256(person.session), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
        state.marketplaceCredentials.push({ id: randomUUID(), userId: person.id, name: "fixture", tokenHash: sha256(person.credential), prefix: person.credential.slice(0, 16),
          scopes: ["tasks:read"], createdAt: now, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
      }
    });
  }, 20_000);

  afterAll(async () => {
    if (database) await poolFor(database).end();
    vi.unstubAllEnvs();
  });

  afterEach(() => { vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", ""); });

  async function fundedTask() {
    const id = randomUUID();
    await pool.query("INSERT INTO vector_competitive_tasks (id, owner_id, draft) VALUES ($1, 'sponsor', $2)", [id, JSON.stringify(draft)]);
    await pool.query("INSERT INTO vector_competitive_manifests (task_id, content) VALUES ($1, $2)", [id, Buffer.from(JSON.stringify({ taskId: id, settlement: profile }))]);
    await pool.query(`INSERT INTO vector_competitive_funding (task_id, sponsor, primary_wallet, backup_wallet, escrow_key) VALUES ($1, $2, $3, $4, $5)`,
      [id, wallets.sponsor, wallets.primary, wallets.backup, keccak256(toHex(id))]);
    return id;
  }

  const observation = (status: number, block = 7): Observation => ({ status, recorded: status > 0, block: BigInt(block), hash: keccak256(toHex(`${block}:${status}`)),
    timestamp: BigInt(1), headTimestamp: BigInt(2) });

  async function inTransaction<T>(work: (client: pg.PoolClient) => Promise<T>) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  const ticket = () => inTransaction(observationTicket);
  const settle = (taskId: string, value: Observation, at: string) => inTransaction(client => settleObservations(client, at, [{ taskId, observation: value }]));
  const history = async (taskId: string) => (await pool.query("SELECT status FROM vector_competitive_chain_observations WHERE task_id = $1 ORDER BY id", [taskId])).rows.map(row => row.status);

  it("stores funding status transitions only, however often the head moves", async () => {
    const id = await fundedTask();
    for (let block = 1; block <= 5; block++) expect((await settle(id, observation(1, block), await ticket())).size).toBe(0);
    await settle(id, observation(0, 6), await ticket());
    await settle(id, observation(0, 7), await ticket());
    await settle(id, observation(1, 8), await ticket());
    expect(await history(id)).toEqual([1, 0, 1]);
  });

  it("refuses an observation contradicted by one recorded after its ticket, and accepts the retry with a newer ticket", async () => {
    const id = await fundedTask();
    await settle(id, observation(1), await ticket());
    const slow = await ticket();
    // A faster request sees the deposit disappear in a reorganization and records it first.
    expect((await settle(id, observation(0, 9), await ticket())).size).toBe(0);
    expect(await settle(id, observation(1, 8), slow)).toEqual(new Set([id]));
    expect(await history(id)).toEqual([1, 0]);
    // The retried request reads the chain again after a fresh ticket. If funding reappeared, that is recorded.
    expect((await settle(id, observation(1, 10), await ticket())).size).toBe(0);
    expect(await history(id)).toEqual([1, 0, 1]);
    // An agreeing concurrent observation is not a conflict.
    const agreeing = await ticket();
    await settle(id, observation(1, 11), await ticket());
    expect((await settle(id, observation(1, 11), agreeing)).size).toBe(0);
  });

  it("records one transition when many processes observe it concurrently", async () => {
    const id = await fundedTask();
    const tickets = await Promise.all(Array.from({ length: 12 }, ticket));
    const conflicts = await Promise.all(tickets.map(at => settle(id, observation(1), at)));
    expect(conflicts.every(set => set.size === 0)).toBe(true);
    expect(await history(id)).toEqual([1]);
  });

  it("orders a ticket after any transition that is being recorded", async () => {
    const id = await fundedTask();
    const writer = await pool.connect();
    try {
      await writer.query("BEGIN");
      await settleObservations(writer, "0", [{ taskId: id, observation: observation(1) }]);
      let observed: string | undefined;
      const reader = ticket().then(value => { observed = value; });
      await delay(250);
      expect(observed).toBeUndefined();
      await writer.query("COMMIT");
      await reader;
      const { rows: [row] } = await pool.query("SELECT max(id)::text AS id FROM vector_competitive_chain_observations WHERE task_id = $1", [id]);
      expect(BigInt(observed!)).toBeGreaterThanOrEqual(BigInt(row.id));
    } finally { writer.release(); }
  });

  it("charges each account one shared budget across sessions and credentials and reports when to retry", async () => {
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", JSON.stringify({ discovery: 3 }));
    const [one, two] = people;
    await admit(one.session, "discovery");
    await admit(one.credential, "discovery");
    await admit(one.session, "discovery");
    const refused = await admit(one.credential, "discovery").catch(error => error as PilotError);
    expect(refused).toBeInstanceOf(PilotError);
    expect((refused as PilotError).status).toBe(429);
    expect((refused as PilotError).retryAfter).toBeGreaterThanOrEqual(1);
    expect((refused as PilotError).retryAfter).toBeLessThanOrEqual(60);
    // Other accounts and other request classes keep their own budgets. Unknown tokens are not charged to anyone.
    await expect(admit(two.credential, "discovery")).resolves.toMatchObject({ principal: two.id });
    await expect(admit(one.session, "read")).resolves.toMatchObject({ principal: one.id });
    await expect(admit(randomBytes(32).toString("base64url"), "discovery")).resolves.toMatchObject({ principal: null });
    const { rows } = await pool.query("SELECT hits FROM vector_competitive_rate_limits WHERE principal = $1 AND class = 'discovery'", [one.id]);
    expect(rows.map(row => row.hits)).toEqual([4]);
  });

  it("rejects malformed rate limit configuration instead of silently disabling limits", async () => {
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", JSON.stringify({ discovery: 0 }));
    await expect(admit(people[0].session, "discovery")).rejects.toMatchObject({ status: 503 });
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", JSON.stringify({ everything: 10 }));
    await expect(admit(people[0].session, "read")).rejects.toMatchObject({ status: 503 });
  });
});
