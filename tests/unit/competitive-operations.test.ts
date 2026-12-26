/** The commands an operator runs against a deployment, as separate processes: migrations, the check of the stored files, and what follows a restore. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { canonicalJson, sha256 } from "../../lib/platform/canonical";
import { poolFor } from "../../lib/platform/database";
import { beat } from "../../lib/platform/heartbeat";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import type { Part } from "../../lib/competitive/operations";
import { recordsLost, resumeRecords } from "../../lib/competitive/restores";
import { DirectoryStore } from "../../lib/storage/store";
import { beginUpload, readUpload } from "../../lib/storage/uploads";
import { committedEvaluator } from "../../lib/verification/evaluator";
import { disposableSchema, fixtureProfile, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl } from "../support/pg-fixture";

const command = (script: string, env: Record<string, string>) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve =>
  execFile(process.execPath, ["--no-warnings", script], { env: { PATH: process.env.PATH!, NODE_ENV: "test", ...env } }, (error, stdout, stderr) =>
    resolve({ code: error ? Number(error.code) : 0, stdout, stderr })));

describe.skipIf(!testDatabaseUrl)("a database that fails while the application runs", () => {
  // An error event that nobody handles ends a worker, with the check that it is running. Vitest reports it as a failure of this file.
  it("fails the queries on the connections that it ends, and nothing else", async () => {
    const target = new URL(testDatabaseUrl!);
    target.searchParams.set("application_name", `ends-${randomUUID()}`);
    const pool = poolFor(target.toString());
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const admin = new pg.Client({ connectionString: testDatabaseUrl! });
    await admin.connect();
    try {
      const [asking, thinking, idle] = await Promise.all([pool.connect(), pool.connect(), pool.connect()]);
      idle.release();
      const answer = expect(asking.query("SELECT pg_sleep(20)")).rejects.toThrow("terminating connection");
      const ended = Promise.all([asking, thinking, idle].map(client => new Promise(done => client.once("end", done))));
      await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1", [target.searchParams.get("application_name")]);
      await answer;
      await ended;
      await expect(thinking.query("SELECT 1")).rejects.toThrow();
      asking.release();
      thinking.release();
      expect((await pool.query("SELECT 1 AS works")).rows).toEqual([{ works: 1 }]);
      expect(said.mock.calls.map(call => String(call[0])).filter(line => line.includes("database connection"))).toHaveLength(1);
    } finally {
      said.mockRestore();
      await admin.end();
      await pool.end();
    }
  });

  it("does not hold a request that it never answers", async () => {
    const real = new URL(testDatabaseUrl!);
    let silent = false;
    const between = createServer(near => {
      const far = connect(Number(real.port), real.hostname);
      near.on("data", data => far.write(data));
      far.on("data", data => { if (!silent) near.write(data); });
      for (const [one, other] of [[near, far], [far, near]]) { one.on("error", () => undefined); one.on("close", () => other.destroy()); }
    });
    await new Promise<void>(done => between.listen(0, "127.0.0.1", done));
    const target = new URL(testDatabaseUrl!);
    target.hostname = "127.0.0.1";
    target.port = String((between.address() as AddressInfo).port);
    vi.stubEnv("VECTOR_DB_ANSWER_TIMEOUT_MS", "1000");
    const pool = poolFor(target.toString());
    try {
      const client = await pool.connect();
      await client.query("BEGIN");
      silent = true;
      const asked = Date.now();
      await expect(client.query("SELECT 1")).rejects.toThrow("did not answer");
      await expect(client.query("ROLLBACK")).rejects.toThrow();
      expect(Date.now() - asked).toBeLessThan(3000);
      client.release();
      silent = false;
      expect((await pool.query("SELECT 1 AS works")).rows).toEqual([{ works: 1 }]);
    } finally {
      vi.unstubAllEnvs();
      await pool.end();
      await new Promise(done => between.close(done));
    }
  });
});

describe.skipIf(!testDatabaseUrl)("migrations", () => {
  const schema = `operations_${randomUUID().replaceAll("-", "")}`;
  const target = new URL(testDatabaseUrl ?? "postgres://127.0.0.1/none");
  target.searchParams.set("options", `-c search_path=${schema}`);
  const env = { DATABASE_URL: target.toString() };
  let client: pg.Client;
  beforeAll(async () => {
    client = new pg.Client({ connectionString: env.DATABASE_URL });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
  });
  afterAll(async () => { await client.query(`DROP SCHEMA ${schema} CASCADE`); await client.end(); });

  it("applies each file once, also when two deployments start together", async () => {
    const files = (await readdir("db/migrations")).filter(name => name.endsWith(".sql")).sort();
    const runs = await Promise.all([command("scripts/migrate.mjs", env), command("scripts/migrate.mjs", env)]);
    expect(runs.map(run => run.code)).toEqual([0, 0]);
    expect(runs.map(run => run.stdout).join("").trim().split("\n")).toEqual(files.map(name => `applied ${name}`));
    expect(await command("scripts/migrate.mjs", env)).toMatchObject({ code: 0, stdout: "" });
  });

  it("refuses the database of a later release", async () => {
    await client.query("INSERT INTO vector_schema_migrations (version) VALUES ('999_later.sql')");
    const refused = await command("scripts/migrate.mjs", env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("belongs to a later release (999_later.sql)");
  });
});

describe.skipIf(!testDatabaseUrl)("the check of stored files", () => {
  let root: string;
  let store: DirectoryStore;
  let database: string;
  let drop: () => Promise<unknown>;
  const put = async (content: string) => {
    const handle = await store.begin(randomUUID());
    const tag = await store.part(handle, 0, Buffer.from(content));
    const { sha256: digest, sizeBytes } = await store.finish(handle, [{ index: 0, tag }]);
    await store.promote(handle, digest);
    await store.discard(handle);
    await poolFor(database).query("INSERT INTO vector_objects (sha256, size_bytes) VALUES ($1, $2)", [digest, sizeBytes]);
    return digest;
  };
  const path = (digest: string) => join(root, "objects", digest.slice(0, 2), digest);
  const check = async () => {
    const { code, stdout } = await command("scripts/files-check.mjs", { DATABASE_URL: database, VECTOR_OBJECT_STORE_DIR: root });
    return { code, ...JSON.parse(stdout) };
  };
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "vector-files-"));
    store = new DirectoryStore(root);
    await store.check();
    const { pool, schema, database: url } = await disposableSchema(testDatabaseUrl!, "files");
    database = url;
    drop = async () => { await pool.query(`DROP SCHEMA ${schema} CASCADE`); await pool.end(); await rm(root, { recursive: true, force: true }); };
  });
  afterAll(async () => { await drop?.(); });

  it("reads every file, and names those that are damaged or missing", async () => {
    const digests = await Promise.all(Array.from({ length: 9 }, (_, index) => put(`file ${index}`)));
    expect(await check()).toEqual({ code: 0, files: 9, bytes: 54, missing: [], damaged: [] });
    await chmod(path(digests[0]), 0o600);
    await writeFile(path(digests[0]), "file X");
    await rm(path(digests[1]));
    // One of the two belongs to something.
    await poolFor(database).query(`INSERT INTO vector_snapshots (id, owner_id, object_sha256, size_bytes, tree_digest, file_count, content_bytes, source)
      VALUES ($1, 'somebody', $2, 6, $3, 1, 6, '{}')`, [randomUUID(), digests[1], sha256("tree")]);
    expect(await check()).toEqual({ code: 1, files: 9, bytes: 48, missing: [{ sha256: digests[1], used: true }], damaged: [{ sha256: digests[0], used: false }] });
  });

  it("says that nothing could be checked when the storage is not there", async () => {
    const result = await command("scripts/files-check.mjs", { DATABASE_URL: database });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("no file storage configured");
  });
});

describe.skipIf(!testDatabaseUrl)("after a restore from a backup", () => {
  let pool: pg.Pool;
  let env: { DATABASE_URL: string };
  let drop: () => Promise<unknown>;
  beforeAll(async () => {
    const { pool: opened, schema, database } = await disposableSchema(testDatabaseUrl!, "restores");
    pool = opened;
    env = { DATABASE_URL: database };
    drop = async () => { await pool.query(`DROP SCHEMA ${schema} CASCADE`); await pool.end(); };
  });
  afterAll(async () => { vi.unstubAllEnvs(); await drop?.(); });

  it("notes the time whose records are missing, and ends what may have ended in it already", async () => {
    const [owner, other] = [person("rs-owner"), person("rs-other")];
    vi.stubEnv("DATABASE_URL", env.DATABASE_URL);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_OBJECT_STORE_DIR", await mkdtemp(join(tmpdir(), "vector-files-")));
    await seedPeople([owner, other]);
    await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2), ($3, $4)", [owner.id, `0x${"a1".repeat(20)}`, other.id, `0x${"b1".repeat(20)}`]);
    const change = (who: string, old: string, next: string, confirmed: boolean) => pool.query(`INSERT INTO vector_wallet_changes (user_id, address, replaces, confirmed, effective_at)
      VALUES ($1, $2, $3, $4, clock_timestamp() + CASE WHEN $4 THEN interval '0' ELSE interval '49 hours' END)`, [who, `0x${next.repeat(20)}`, `0x${old.repeat(20)}`, confirmed]);
    await change(owner.id, "a1", "a2", false);
    await change(other.id, "b1", "b2", true);
    const begun = await beginUpload(owner.session, { sizeBytes: 10, sha256: sha256("ten bytes.") });
    // The backup was made three hours ago, when the chain's clock stood at 1,000,000.
    await pool.query("INSERT INTO vector_worker_heartbeats (worker_id, version, last_seen_at, capabilities) VALUES ('w', '1', now() - interval '3 hours', '{}')");
    await pool.query("INSERT INTO vector_competitive_chain_clock (chain_id, head_number, head_timestamp, observed_at) VALUES (31337, 5, 1000000, now() - interval '4 hours')");

    const run = await command("scripts/after-restore.mjs", env);
    expect(run).toMatchObject({ code: 0, stderr: "" });
    const said = JSON.parse(run.stdout);
    expect(said).toMatchObject({ sessionsEnded: 2, walletChangesCancelled: 1, uploadsEnded: 1 });
    // An agent that continues its upload learns that it has to start again. Its credential still works.
    expect(await readUpload(begun.id, owner.credential)).toMatchObject({ state: "expired" });
    expect(Date.now() - Date.parse(said.recordsUntil)).toBeGreaterThan(2.9 * 3600_000);
    expect(Date.now() - Date.parse(said.recordsUntil)).toBeLessThan(3.1 * 3600_000);
    expect((await pool.query("SELECT vector_usable_wallet($1) AS owner, vector_usable_wallet($2) AS other", [owner.id, other.id])).rows).toEqual([{ owner: `0x${"a1".repeat(20)}`, other: `0x${"b2".repeat(20)}` }]);

    const missing = async (at: number, chainId = 31337) => Boolean(await recordsLost(pool, chainId, BigInt(at)));
    expect([await missing(999_999), await missing(1_000_000), await missing(9_000_000), await missing(1_000_000, 84532)]).toEqual([false, true, true, false]);
    await resumeRecords(pool, 84532, BigInt(1_000_500));
    await resumeRecords(pool, 31337, BigInt(1_010_800));
    await resumeRecords(pool, 31337, BigInt(1_020_000));
    expect([await missing(1_010_800), await missing(1_010_801)]).toEqual([true, false]);
  });

  it("also works for a database that never had a worker, and says so when there is none", async () => {
    await pool.query("DELETE FROM vector_worker_heartbeats");
    await pool.query("DELETE FROM vector_competitive_chain_clock");
    expect(await command("scripts/after-restore.mjs", env)).toMatchObject({ code: 0, stdout: expect.stringContaining('"sessionsEnded":0') });
    expect(await command("scripts/after-restore.mjs", { DATABASE_URL: "postgres://127.0.0.1:1/none" })).toMatchObject({ code: 1, stderr: expect.stringContaining("cannot be reached") });
  });
});

describe.skipIf(!testDatabaseUrl)("what an administrator sees of the server", () => {
  const admin = person("ops-admin");
  const member = person("ops-member");
  const attestor = `0x${"ab".repeat(20)}`;
  const earlier = `0x${"cd".repeat(20)}`;
  const release = `competitive/${committedEvaluator().version}`;
  let pool: pg.Pool;
  let drop: () => Promise<unknown>;
  const see = (token?: string) => handleCompetitiveRequest(new Request("https://vector.example.com/api/marketplace/v2/operations", {
    headers: !token ? {} : token.startsWith("vec_ext_") ? { authorization: `Bearer ${token}` } : { cookie: `vector_pilot_session=${token}` } }));
  const parts = async () => {
    const response = await see(admin.session);
    expect(response.status).toBe(200);
    return (await response.json() as { parts: Part[] }).parts;
  };
  const part = async (name: string) => (await parts()).find(item => item.name === name);
  const silent = (process: string) => pool.query("UPDATE vector_worker_heartbeats SET last_seen_at = clock_timestamp() - interval '10 minutes' WHERE worker_id = $1", [process]);
  const working = (about: object = {}) => beat(pool, "w1", release, { kind: "competitive", sandbox: "docker", boundary: "container", ...about });
  const clock = (chainId: number, ago: string, behind: string) => pool.query(`INSERT INTO vector_competitive_chain_clock (chain_id, head_number, head_timestamp, observed_at)
    VALUES ($1, 77, extract(epoch FROM clock_timestamp() - $2::interval - $3::interval)::bigint, clock_timestamp() - $2::interval)
    ON CONFLICT (chain_id) DO UPDATE SET head_timestamp = EXCLUDED.head_timestamp, observed_at = EXCLUDED.observed_at`, [chainId, ago, behind]);
  const profile = (chainId: number, version = 4) => ({ id: chainId === 31337 ? "local-competitive" : "base-sepolia-competitive", version, chainId, contractAddress: `0x${"c1".repeat(20)}`, tokenAddress: `0x${"7e".repeat(20)}`, attestor });
  beforeAll(async () => {
    const { pool: opened, schema, database } = await disposableSchema(testDatabaseUrl!, "status");
    pool = opened;
    drop = async () => { await pool.query(`DROP SCHEMA ${schema} CASCADE`); await pool.end(); };
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_OBJECT_STORE_DIR", await mkdtemp(join(tmpdir(), "vector-files-")));
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", JSON.stringify(profile(31337)));
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", "http://127.0.0.1:8545");
    await seedPeople([admin, member]);
    await pool.query("UPDATE vector_accounts SET role = 'admin' WHERE id = $1", [admin.id]);
  });
  afterAll(async () => { vi.unstubAllEnvs(); await drop?.(); });

  it("is for administrators in their browser, and for nobody else", async () => {
    expect((await see()).status).toBe(401);
    expect((await see(admin.credential)).status).toBe(401);
    const refused = await see(member.session);
    expect([refused.status, (await refused.json() as { code: string }).code]).toEqual([403, "forbidden"]);
  });

  it("finds nothing wrong with a server that works, and names what is not set up", async () => {
    const space = vi.spyOn(DirectoryStore.prototype, "space").mockResolvedValue({ free: 40 * 1024 ** 3, total: 200 * 1024 ** 3 });
    await working();
    await beat(pool, "a1", "attestor", { kind: "attestor", address: attestor, funded: true });
    await clock(31337, "5 seconds", "3 days");
    const found = await parts();
    expect(found.filter(item => item.state === "attention")).toEqual([]);
    expect(found.filter(item => item.state === "off").map(item => item.name)).toEqual(["Email", "Backup"]);
    expect(found.find(item => item.name === "Worker")!.text).toBe("It runs. Submitted code is run in containers.");
    // A private chain only makes blocks when something happens, so its old last block means nothing.
    expect(found.find(item => item.name === "Chain")!.text).toBe("Vector test chain answers. Its last block is 77.");
    expect(found.find(item => item.name === "Attestor")!.text).toBe(`It runs as ${attestor}.`);
    space.mockRestore();
  });

  it("says when a process has stopped, and what that means", async () => {
    await silent("w1");
    expect(await part("Worker")).toMatchObject({ state: "attention", text: expect.stringContaining("no submission is checked"), commands: ["docker compose up -d worker", "docker compose logs --tail 50 worker"] });
    // The worker reads the chain, so its silence is not the chain's.
    expect(await part("Chain")).toMatchObject({ state: "off" });
    await working({ boundary: null });
    expect(await part("Worker")).toBeUndefined();
    expect(await part("Sandbox")).toMatchObject({ state: "attention" });
    await beat(pool, "w1", "competitive/0.0.1", { kind: "competitive", sandbox: "none" });
    expect(await part("Worker")).toMatchObject({ state: "attention", text: expect.stringContaining("different releases") });
    await working({ boundary: "microvm" });
    expect(await part("Worker")).toMatchObject({ state: "ok", text: "It runs. Submitted code is run in virtual machines." });

    await beat(pool, "a1", "attestor", { kind: "attestor", address: attestor, funded: false });
    expect(await part("Attestor")).toMatchObject({ state: "attention", text: expect.stringContaining("no ether") });
    await silent("a1");
    expect(await part("Attestor")).toMatchObject({ state: "attention", text: expect.stringContaining("has stopped") });
    await beat(pool, "a1", "attestor", { kind: "attestor", address: attestor, funded: true });
  });

  it("judges the chain by whether it answers, and a public one also by the age of its last block", async () => {
    await clock(31337, "4 minutes", "0");
    expect(await part("Chain")).toMatchObject({ state: "attention", text: expect.stringContaining("does not answer"), commands: ["docker compose up -d anvil", "docker compose logs --tail 50 anvil"] });
    await clock(31337, "5 seconds", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", JSON.stringify(profile(84532)));
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", "https://rpc.example.com");
    await clock(84532, "5 seconds", "20 minutes");
    expect(await part("Chain")).toMatchObject({ state: "attention", text: expect.stringContaining("20 minutes behind Base Sepolia") });
    await clock(84532, "5 seconds", "4 seconds");
    expect(await part("Chain")).toMatchObject({ state: "ok" });
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", JSON.stringify(profile(31337)));
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", "http://127.0.0.1:8545");
  });

  it("lists checks that wait too long or failed by themselves, rewards by attestor, and payments that nothing explains", async () => {
    const seeded = { deliverables: [{ name: "a.json", format: "json" }], criteria: [{ id: "c1", method: "schema", deliverable: "a.json", config: { type: "object" } }] };
    const mine = await seedTask(pool, { ...seeded, profile: profile(31337) });
    await seedTask(pool, { ...seeded, profile: { ...profile(31337), attestor: earlier } });
    await seedTask(pool, { ...seeded, profile: fixtureProfile });
    expect((await part("Payments"))!.text).toBe("3 rewards are in escrow.");
    expect((await part("Attestor"))!.text).toContain("1 reward in escrow depends on it.");
    expect(await part("Earlier attestor")).toMatchObject({ state: "attention", text: expect.stringContaining(`${earlier} has never run`) });

    const { id } = await seedSubmission(pool, mine.id, member.id, [{ name: "a.json", format: "json", content: "{}" }]);
    expect(await part("Checks")).toMatchObject({ state: "ok", text: "1 check waits, 0 running." });
    await pool.query("UPDATE vector_competitive_jobs SET available_at = clock_timestamp() - interval '40 minutes' WHERE submission_id = $1", [id]);
    expect(await part("Checks")).toMatchObject({ state: "attention" });
    await pool.query("UPDATE vector_competitive_jobs SET status = 'unresolved', unresolved_at = clock_timestamp(), last_error = 'sandbox-failed' WHERE submission_id = $1", [id]);
    await pool.query(`INSERT INTO vector_competitive_verification_attempts (submission_id, attempt, round, worker_id, started_at, outcome, error_code, diagnostic, evidence_digest)
      VALUES ($1, 1, 1, 'w1', clock_timestamp(), 'execution-error', 'sandbox-failed', 'no such image', $2)`, [id, sha256("receipt")]);
    expect(await part("Failed checks")).toMatchObject({ state: "attention", text: expect.stringContaining("1 submission could not be checked"),
      tasks: [{ id: mine.id, note: expect.stringMatching(/could not start the sandbox.*Reported: no such image/) }] });

    const document = canonicalJson({ decision: "pay", recipient: `0x${"aa".repeat(20)}` });
    const settle = (event: string, recipient: string, log: number) => pool.query(`INSERT INTO vector_competitive_settlement_receipts (task_id, tx_hash, block_hash, block_number, event_index, event, content)
      VALUES ($1, $2, $3, 20, $4, $5, $6)`, [mine.id, `0x${"1".repeat(64)}`, `0x${"2".repeat(64)}`, log, event, JSON.stringify({ resolutionHash: sha256(document), recipient, outcome: 1, artifactHash: "0".repeat(64) })]);
    await settle("paid", `0x${"AA".repeat(20)}`, 0);
    expect(await part("Payments")).toMatchObject({ state: "attention", tasks: [{ id: mine.id, note: expect.stringContaining("No outcome is recorded") }] });
    await pool.query("INSERT INTO vector_competitive_resolutions (task_id, content) VALUES ($1, $2)", [mine.id, Buffer.from(document)]);
    expect(await part("Payments")).toMatchObject({ state: "ok" });
    // What is decided waits for nobody.
    expect(await part("Failed checks")).toBeUndefined();
    await settle("paid", `0x${"bb".repeat(20)}`, 1);
    expect(await part("Payments")).toMatchObject({ state: "attention", tasks: [{ id: mine.id, note: expect.stringContaining("differs from the recorded outcome") }] });
  });

  it("follows emails, files, accounts and backups", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "smtp");
    expect(await part("Email")).toMatchObject({ state: "ok" });
    const mail = (id: string, state: string) => pool.query(`INSERT INTO vector_outbox (id, type, recipient, payload, created_at, attempts, claimed_at, sent_at, error_message)
      VALUES ($1, 'invitation', 'x@example.test', 'sealed', clock_timestamp(), 1, clock_timestamp(), ${state === "sent" ? "clock_timestamp(), NULL" : "NULL, '535 Authentication failed'"})`, [id]);
    await mail("outbox-01", "failed");
    expect(await part("Email")).toMatchObject({ state: "attention", text: expect.stringContaining("535 Authentication failed") });
    expect(JSON.stringify(await parts())).not.toContain("x@example.test");
    await mail("outbox-02", "sent");
    expect(await part("Email")).toMatchObject({ state: "ok" });

    const space = vi.spyOn(DirectoryStore.prototype, "space").mockResolvedValue({ free: 40 * 1024 ** 3, total: 200 * 1024 ** 3 });
    expect(await part("Files")).toMatchObject({ state: "ok", text: "0 files, 0 MiB. 40.0 GiB of the disk is free." });
    space.mockResolvedValue({ free: 9 * 1024 ** 3, total: 200 * 1024 ** 3 });
    expect(await part("Files")).toMatchObject({ state: "attention", text: expect.stringContaining("Only 9.0 GiB of the disk is free.") });
    space.mockRestore();
    const file = join(process.env.VECTOR_OBJECT_STORE_DIR!, "not-a-directory");
    await writeFile(file, "");
    vi.stubEnv("VECTOR_OBJECT_STORE_DIR", file);
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await part("Files")).toMatchObject({ state: "attention", text: expect.stringContaining("cannot be written") });
    expect(log.mock.calls.join("")).toContain('"error":"file storage"');
    log.mockRestore();

    await pool.query("INSERT INTO vector_backups VALUES (clock_timestamp() - interval '2 days')");
    expect(await part("Backup")).toMatchObject({ state: "attention" });
    await pool.query("INSERT INTO vector_backups DEFAULT VALUES");
    expect(await part("Backup")).toMatchObject({ state: "ok" });
    vi.stubEnv("VECTOR_APP_ORIGIN", "https://vector.example.com/");
    expect(await part("Settings")).toMatchObject({ state: "attention", text: expect.stringContaining("VECTOR_APP_ORIGIN: must be an origin") });
  });
});
