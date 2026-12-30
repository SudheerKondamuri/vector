import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import pg from "pg";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { handlePilotRequest } from "../../lib/pilot-server/http";
import { poolFor, sha256 } from "../../lib/pilot-server/store";
import { runCli } from "../../cli/vector";
import type { CompetitiveTask } from "../../lib/competitive/types";

const url = process.env.VECTOR_M2_TEST_DATABASE_URL;
const origin = "http://127.0.0.1:3000";
const profile = JSON.stringify({ id: "local-competitive", version: 4, chainId: 31337, contractAddress: `0x${"a".repeat(40)}`, tokenAddress: `0x${"b".repeat(40)}` });
const ids = ["sponsor-fixture", "independent-primary", "independent-backup", "admin-fixture"];
const accounts = ids.map(id => ({ id, token: randomBytes(32).toString("base64url") }));
const sponsor = accounts[0];
const admin = accounts[3];
const api = "/api/marketplace/v2/tasks";
type Account = typeof sponsor;

function request(path: string, method: string, data?: unknown, account: Account = sponsor, headers: Record<string, string> = {}) {
  const type = Buffer.isBuffer(data) ? "application/octet-stream" : "application/json";
  return handleCompetitiveRequest(new Request(origin + path, {
    method, headers: { cookie: `vector_pilot_session=${account.token}`, origin, "content-type": type, ...headers },
    ...(data === undefined ? {} : { body: Buffer.isBuffer(data) ? new Uint8Array(data) : JSON.stringify(data) }),
  }));
}

const match = (t: CompetitiveTask) => ({ "if-match": `"${t.revision}"` });
async function taskOf(response: Response, status: number) {
  const result = await response.json();
  expect(response.status, result.error).toBe(status);
  return result.task as CompetitiveTask;
}

function draft(format: "json" | "unified-diff", name: string) {
  return { title: "Competitive brief", objective: "Produce the declared deliverable", scope: "A bounded task scope", capacity: 5,
    submissionDeadline: new Date(Date.now() + 86_400_000).toISOString(), reviewHours: 24, challengeHours: 48,
    primaryReviewerId: accounts[1].id, backupReviewerId: accounts[2].id, rewardAtomic: "1000000",
    deliverables: [{ name, format }], criteria: [{ id: "format", description: "Correct artifact format", deliverable: name, method: "artifact-format@1" }],
    selection: { method: "sponsor-choice", rules: "Select among submissions meeting the published criteria." },
  };
}

describe.skipIf(!url)("M2 agreements on PostgreSQL", () => {
  const schema = `m2_${randomUUID().replaceAll("-", "")}`;
  let database: string;
  let directory: string;

  beforeAll(async () => {
    const target = new URL(url!);
    if (!["postgresql:", "postgres:"].includes(target.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
      || !/^\/vector_m2_[a-z0-9_]*test$/.test(target.pathname) || target.search) throw new Error("Use a disposable loopback vector_m2_*test database.");
    const setup = new pg.Client({ connectionString: url });
    await setup.connect();
    try { await setup.query(`CREATE SCHEMA ${schema}`); } finally { await setup.end(); }
    target.searchParams.set("options", `-c search_path=${schema}`);
    database = target.toString();
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_APP_ORIGIN", origin);
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", profile);
    const pool = poolFor(database);
    for (const file of ["001_production_foundation.sql", "002_marketplace_access.sql"]) {
      await pool.query(await readFile(join("db", "migrations", file), "utf8"));
    }
    // Seed the pre-011 shape (accounts inside the JSON row) so the later migrations upgrade real legacy data.
    const now = new Date().toISOString();
    await pool.query("UPDATE vector_pilot_state SET payload = payload || $1::jsonb WHERE id = 1", [JSON.stringify({
      users: accounts.map(account => ({ id: account.id, email: `${account.id}@example.test`, name: account.id, role: account === admin ? "admin" : "member", emailVerifiedAt: now, createdAt: now,
        passwordHash: `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}` })),
      sessions: accounts.map(account => ({ userId: account.id, tokenHash: sha256(account.token), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() })),
      reviewerGrants: accounts.slice(1, 3).map(account => ({ userId: account.id, grantedBy: admin.id, grantedAt: now })),
    })]);
    const before = await pool.query("SELECT payload FROM vector_pilot_state WHERE id = 1");
    await pool.query(await readFile("db/migrations/003_competitive_agreements.sql", "utf8"));
    await pool.query(await readFile("db/migrations/004_competitive_marketplace.sql", "utf8"));
    expect((await pool.query("SELECT payload FROM vector_pilot_state WHERE id = 1")).rows).toEqual(before.rows);
    for (const file of (await readdir(join("db", "migrations"))).filter(name => /^\d+_.+\.sql$/.test(name) && name >= "005").sort()) {
      await pool.query(await readFile(join("db", "migrations", file), "utf8"));
    }
    directory = await mkdtemp(join(tmpdir(), "vector-m2-cli-"));
  }, 15000);

  afterAll(async () => {
    if (database) await poolFor(database).end();
    if (directory) await rm(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("persists two categories, seals exact inputs, exports the same bytes and retains them after abandonment", async () => {
    for (const [format, name, content] of [
      ["json", "dataset.json", '{ "rows": [1,2] }\n'],
      ["unified-diff", "change.patch", "--- a/module.py\n+++ b/module.py\n@@ -1 +1 @@\n-a = 1\n+a = 2\n"],
    ] as const) {
      let t = await taskOf(await request(api, "POST", draft(format, name)), 201);
      const path = api + "/" + t.id;
      t = await taskOf(await request(path + "/inputs", "POST", Buffer.from(content), sponsor, { ...match(t), "x-vector-input-name": name, "x-vector-input-format": format }), 201);
      const input = `${path}/inputs/${t.inputs[0].id}`;
      expect(await (await request(input, "GET")).text()).toBe(content);
      expect((await request(input, "GET", undefined, admin)).status).toBe(404);
      expect((await request(path, "PATCH", draft(format, name), accounts[1], match(t))).status).toBe(404);
      const committed = await taskOf(await request(path + "/commit", "POST", {}, sponsor, match(t)), 200);
      expect(committed.state).toBe("committed");
      expect(await taskOf(await request(path + "/commit", "POST", {}, sponsor, match(t)), 200)).toEqual(committed);
      const response = await request(path + "/manifest", "GET");
      const manifest = await response.text();
      expect(sha256(manifest)).toBe(committed.manifestHash);
      expect(JSON.parse(manifest).inputs[0].sha256).toBe(sha256(content));
      expect(response.headers.get("x-vector-manifest-sha256")).toBe(committed.manifestHash);
      const cliConfig = join(directory, "auth.json"), output = join(directory, name + ".manifest.json");
      await writeFile(cliConfig, JSON.stringify({ api: origin + "/api/marketplace/v2", token: sponsor.token, kind: "session" }), { mode: 0o600 });
      const messages: string[] = [];
      expect(await runCli(["task", "manifest", t.id, "--output", output], {
        env: { VECTOR_CREDENTIALS: cliConfig }, stdout: () => {}, stderr: line => messages.push(line),
        fetch: (path, init) => handleCompetitiveRequest(new Request(path, init)),
      }), messages.join("")).toBe(0);
      expect(await readFile(output, "utf8")).toBe(manifest);
      for (const sql of [
        "UPDATE vector_competitive_tasks SET state='open' WHERE id=$1",
        "UPDATE vector_competitive_tasks SET draft='{}', revision=revision+1 WHERE id=$1",
        "UPDATE vector_competitive_manifests SET content=convert_to('{}','UTF8') WHERE task_id=$1",
        "DELETE FROM vector_competitive_manifests WHERE task_id=$1",
        "DELETE FROM vector_competitive_inputs WHERE task_id=$1",
      ]) await expect(poolFor(database).query(sql, [t.id])).rejects.toMatchObject({ code: "23514" });
      const abandoned = await taskOf(await request(path + "/abandon", "POST", {}), 200);
      expect(abandoned).toMatchObject({ state: "abandoned", manifestHash: committed.manifestHash, inputs: committed.inputs });
      expect(await (await request(path + "/manifest", "GET")).text()).toBe(manifest);
      expect((await request(path + "/commit", "POST", {}, sponsor, match(t))).status).toBe(409);
      // The sponsor can still open what they withdrew. For everybody else it is gone, also for its reviewers.
      const page = `/api/marketplace/v2/discovery/${t.id}`;
      expect(await (await request(page, "GET")).json()).toMatchObject({ task: { id: t.id, manifestHash: committed.manifestHash }, lifecycle: { phase: "abandoned" }, eligibility: { role: "sponsor", canReserve: false }, actions: { reserve: { allowed: false } } });
      for (const other of [accounts[1], accounts[3]]) expect((await request(page, "GET", undefined, other)).status).toBe(404);
      const audit = await poolFor(database).query("SELECT action FROM vector_competitive_audit WHERE task_id=$1 ORDER BY id", [t.id]);
      expect(audit.rows.map(row => row.action)).toEqual(["draft", "committed", "abandoned"]);
      for (const endpoint of ["/publish", "/reserve", "/submissions"]) {
        const refused = await handlePilotRequest(new Request(origin + "/api/pilot/tasks/" + t.id + endpoint,
          { method: "POST", headers: { origin, "content-type": "application/json", cookie: `vector_pilot_session=${sponsor.token}` }, body: "{}" }));
        expect(refused.status).toBe(410);
      }
    }
  }, 15000);

  it("deletes a draft with its text and files, keeps agreements, and limits what an account leaves unfunded", async () => {
    const pool = poolFor(database);
    const listed = async () => (await (await request(api, "GET")).json()).tasks.map((item: { id: string }) => item.id) as string[];
    const secret = { ...draft("json", "result.json"), title: "Not for anybody else" };
    const created = await taskOf(await request(api, "POST", secret), 201);
    const path = `${api}/${created.id}`;
    const t = await taskOf(await request(path + "/inputs", "POST", Buffer.from("{}"), sponsor, { ...match(created), "x-vector-input-name": "input.json", "x-vector-input-format": "json" }), 201);
    await pool.query("INSERT INTO vector_setup_checks (id, task_id, configuration, status, finished_at, results, logs) VALUES ($1, $2, $3, 'done', clock_timestamp(), '[]', $4)",
      [randomUUID(), t.id, "a".repeat(64), JSON.stringify(["what the sponsor's own tests printed"])]);
    await pool.query("INSERT INTO vector_setup_checks (id, task_id, configuration) VALUES ($1, $2, $3)", [randomUUID(), t.id, "b".repeat(64)]);
    expect((await request(path, "DELETE", undefined, accounts[1], match(t))).status).toBe(404);
    expect((await request(path, "DELETE")).status).toBe(428);
    expect((await request(path, "DELETE", undefined, sponsor, { ...match(t), origin: "https://example.test" })).status).toBe(403);
    const stale = await request(path, "DELETE", undefined, sponsor, match(created));
    expect([stale.status, (await stale.json()).code]).toEqual([409, "revision-conflict"]);
    // The database keeps the files of a draft that was not deleted with them.
    await expect(pool.query("UPDATE vector_competitive_tasks SET state = 'abandoned', draft = '{}' WHERE id = $1", [t.id])).rejects.toMatchObject({ code: "23514" });
    expect(await (await request(path, "DELETE", undefined, sponsor, match(t))).json()).toEqual({ deleted: t.id });
    expect(await listed()).not.toContain(t.id);
    for (const [method, action] of [["GET", ""], ["DELETE", ""], ["POST", "/copy"], ["POST", "/abandon"]] as const) {
      expect((await request(path + action, method, method === "POST" ? {} : undefined, sponsor, match(t))).status).toBe(404);
    }
    const { rows: [left] } = await pool.query(`SELECT draft, state, (SELECT count(*)::int FROM vector_competitive_inputs WHERE task_id = t.id) AS inputs,
      (SELECT json_agg(json_build_array(status, logs) ORDER BY configuration) FROM vector_setup_checks WHERE task_id = t.id) AS checks,
      (SELECT json_agg(action ORDER BY id) FROM vector_competitive_audit WHERE task_id = t.id) AS audit FROM vector_competitive_tasks t WHERE id = $1`, [t.id]);
    expect(left).toMatchObject({ draft: {}, state: "abandoned", inputs: 0, checks: [["done", []], ["superseded", null]] });
    expect([left.audit[0], left.audit.at(-1)]).toEqual(["draft", "abandoned"]);

    const second = await taskOf(await request(api, "POST", draft("json", "result.json")), 201);
    const fixed = await taskOf(await request(`${api}/${second.id}/commit`, "POST", {}, sponsor, match(second)), 200);
    expect((await request(`${api}/${fixed.id}`, "DELETE", undefined, sponsor, match(fixed))).status).toBe(409);
    expect(await listed()).toContain(fixed.id);

    const { rows: [{ open }] } = await pool.query("SELECT count(*)::int AS open FROM vector_competitive_tasks WHERE owner_id = $1 AND state <> 'abandoned'", [sponsor.id]);
    await pool.query("INSERT INTO vector_competitive_tasks (id, owner_id, draft) SELECT gen_random_uuid(), $1, '{\"title\":\"One of many\"}' FROM generate_series(1, $2::int)", [sponsor.id, 100 - open]);
    for (const [target, body] of [[api, draft("json", "result.json")], [`${api}/${fixed.id}/copy`, {}]] as const) {
      const full = await request(target, "POST", body);
      expect([full.status, (await full.json()).code]).toEqual([409, "too-many-drafts"]);
    }
    // Cancelling the agreement makes room for one more.
    expect((await request(`${api}/${fixed.id}/abandon`, "POST", {})).status).toBe(200);
    expect((await request(api, "POST", draft("json", "result.json"))).status).toBe(201);
    expect((await request(api, "POST", draft("json", "result.json"))).status).toBe(409);
    expect((await request(api, "POST", draft("json", "result.json"), accounts[1])).status).toBe(201);
    for (const { id } of (await pool.query("SELECT id FROM vector_competitive_tasks WHERE owner_id = $1 AND state = 'draft' AND draft->>'title' = 'One of many'", [sponsor.id])).rows) {
      await pool.query("UPDATE vector_competitive_tasks SET state = 'abandoned', draft = '{}' WHERE id = $1", [id]);
    }
  });

  it("rejects unsafe writes, invalid policy and conflicting edits", async () => {
    const t = await taskOf(await request(api, "POST", draft("json", "result.json")), 201);
    const path = api + "/" + t.id;
    expect((await request(path, "GET", undefined, sponsor, { authorization: `Bearer vec_ext_${"A".repeat(43)}` })).status).toBe(403);
    expect((await request(path + "/fund", "POST", { txHash: "claimed" })).status).toBe(404);
    expect((await request(path + "/commit", "POST", { funded: true }, sponsor, match(t))).status).toBe(400);
    expect((await request(path + "/commit", "POST", {}, sponsor, { ...match(t), origin: "https://example.test" })).status).toBe(403);
    expect((await request(path + "/commit", "POST", {})).status).toBe(428);
    const upload = (content: Buffer, name = "input.json") => request(path + "/inputs", "POST", content, sponsor, {
      ...match(t), "x-vector-input-name": name, "x-vector-input-format": "json",
    });
    expect((await upload(Buffer.from('{"a":1,"a":2}'))).status).toBe(400);
    expect((await upload(Buffer.from("{}"), "../outside.json")).status).toBe(400);
    expect((await upload(Buffer.alloc(1048577))).status).toBe(413);
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", "");
    const unconfigured = await request(path + "/commit", "POST", {}, sponsor, match(t));
    expect(unconfigured.status).toBe(409);
    // Only a stale revision is a revision conflict; the composer offers "reload" for that code alone.
    expect((await unconfigured.json()).code).not.toBe("revision-conflict");
    const stale = await request(path + "/commit", "POST", {}, sponsor, { ...match(t), "if-match": `"${t.revision + 5}"` });
    expect(stale.status).toBe(409);
    expect((await stale.json()).code).toBe("revision-conflict");
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", profile);
    const raced = await Promise.all([
      request(path + "/commit", "POST", {}, sponsor, match(t)),
      request(path, "PATCH", { ...t.draft, title: "Revised brief" }, sponsor, match(t)),
    ]);
    expect(raced.map(response => response.status).sort()).toEqual([200, 409]);
    const latest = await taskOf(await request(path, "GET"), 200);
    if (latest.state === "draft") expect(latest.draft.title).toBe("Revised brief");
    else expect(JSON.parse(await (await request(path + "/manifest", "GET")).text()).title).toBe(t.draft.title);
  });

  it("keeps a check whose settings are still being written, and does not fix the terms with it", async () => {
    vi.stubEnv("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", profile);
    const answer = { id: "answer", description: "Every number is right", deliverable: "result.json", method: "output-match@1" }, terms = draft("json", "result.json");
    // Whoever does not say that it is unfinished gets the refusal that they always got.
    expect((await request(api, "POST", { ...terms, criteria: [{ ...answer, config: {} }] })).status).toBe(400);
    let t = await taskOf(await request(api, "POST", { ...terms, criteria: [{ ...answer, config: { ignoreOrder: true }, unfinished: "yes" }] }), 201);
    const [kept] = t.draft.criteria!;
    expect(kept).toEqual({ ...answer, config: { ignoreOrder: true }, unfinished: expect.stringContaining("expected") });
    expect((await (await request(`${api}/${t.id}`, "GET")).json()).task.draft.criteria).toEqual([kept]);
    const refused = await request(`${api}/${t.id}/commit`, "POST", {}, sponsor, match(t));
    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toContain("Criterion answer (output-match@1): ");
    // The mark goes away by itself once the settings can be used, and nothing of it reaches the agreement.
    t = await taskOf(await request(`${api}/${t.id}`, "PATCH", { ...t.draft, criteria: [{ ...kept, config: { expected: "answer.json", ignoreOrder: true } }] }, sponsor, match(t)), 200);
    expect(t.draft.criteria![0]).not.toHaveProperty("unfinished");
    t = await taskOf(await request(`${api}/${t.id}/inputs`, "POST", Buffer.from("[1]"), sponsor, { ...match(t), "x-vector-input-name": "answer.json", "x-vector-input-format": "json", "x-vector-input-visibility": "hidden" }), 201);
    t = await taskOf(await request(`${api}/${t.id}/commit`, "POST", {}, sponsor, match(t)), 200);
    expect(await (await request(`${api}/${t.id}/manifest`, "GET")).text()).not.toContain("unfinished");
  });

  it("does not try checks on the project while one of them is still being written", async () => {
    const tests = { id: "tests", description: "The tests pass", deliverable: "changes", method: "repository-tests@1", config: { environment: "node", commands: [] }, unfinished: "yes" };
    const t = await taskOf(await request(api, "POST", { ...draft("json", "result.json"), deliverables: [{ name: "changes", format: "change-set" }], criteria: [tests] }), 201);
    expect(await (await request(`${api}/${t.id}/setup-check`, "GET")).json()).toEqual({ setup: null });
    const refused = await request(`${api}/${t.id}/setup-check`, "POST", {}, sponsor, match(t));
    expect([refused.status, (await refused.json()).error]).toEqual([409, "Criterion tests (repository-tests@1): commands must list 1 to 8 shell commands."]);
  });
});
