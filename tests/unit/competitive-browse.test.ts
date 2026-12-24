/** Reading open tasks without an account: only where the deployment allows it, only what anybody may know, and without touching the chain. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { configurationReport } from "../../lib/competitive/config";
import type { AgreementDraft } from "../../lib/competitive/types";
import { poolFor } from "../../lib/platform/database";
import { publicBrowsing } from "../../lib/platform/request";
import { appoint, disposableSchema, person, seedPeople, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfileV4 } from "../support/stub-chain";

const deliverables = [{ name: "answer.json", format: "json" as const }];
const criteria = [{ id: "answer", description: "The total is 42.", method: "json-schema@1" as const, deliverable: "answer.json", config: { schema: { type: "object", required: ["total"], properties: { total: { const: 42 } } } } }];

describe("the setting", () => {
  it("is off unless the operator turns it on, and refuses anything else", () => {
    expect(publicBrowsing({})).toBe(false);
    expect(publicBrowsing({ VECTOR_PUBLIC_BROWSING: "disabled" })).toBe(false);
    expect(publicBrowsing({ VECTOR_PUBLIC_BROWSING: "enabled" })).toBe(true);
    expect(() => publicBrowsing({ VECTOR_PUBLIC_BROWSING: "true" })).toThrow(/"enabled" or "disabled"/);
    expect(configurationReport({ VECTOR_PUBLIC_BROWSING: "yes" }).problems).toContainEqual(expect.stringContaining("VECTOR_PUBLIC_BROWSING"));
    expect(configurationReport({ VECTOR_PUBLIC_BROWSING: "enabled" }).notes).toContainEqual("Open tasks can be read without an account.");
  });
});

describe.skipIf(!testDatabaseUrl)("on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const [sponsor, a] = ["br-sponsor", "br-operator"].map(id => person(id));
  const [primary, backup] = ["br-primary", "br-backup"].map(id => person(id, true));

  async function listed(options: Partial<SeedOptions> = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfileV4, deliverables, criteria, capacity: 2, ...options });
    if (options.unfunded) return task;
    await mirrorEscrow(chain, pool, task, 1, 1);
    for (const who of [primary, backup]) await appoint(pool, task.id, who.id);
    return task;
  }
  async function get(path: string, headers: Record<string, string> = {}, method = "GET") {
    const response = await handleCompetitiveRequest(new Request(`http://127.0.0.1/api/marketplace/v2/${path}`, { method, headers }));
    return { status: response.status, retry: response.headers.get("retry-after"), body: await response.json() };
  }
  const listing = async (headers?: Record<string, string>) => ((await get("discovery", headers)).body.tasks as { id: string }[]).map(item => item.id);

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "browse"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, a], ["tasks:read"]);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(async () => {
    chain.reset();
    chain.useGeneration4();
    vi.stubEnv("VECTOR_PUBLIC_BROWSING", "enabled");
    vi.stubEnv("VECTOR_TRUSTED_PROXY_HOPS", "");
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", "");
    await pool.query("DELETE FROM vector_competitive_rate_limits");
  });

  it("needs an account unless the deployment allows reading", async () => {
    vi.stubEnv("VECTOR_PUBLIC_BROWSING", "");
    const task = await listed();
    for (const path of ["discovery", `discovery/${task.id}`, "capabilities"]) expect(await get(path)).toMatchObject({ status: 401 });
  });

  it("shows what a signed-in account sees before taking part, and asks to sign in", async () => {
    const task = await listed();
    const visitor = (await get(`discovery/${task.id}`)).body;
    const answer = await get(`discovery/${task.id}`, { authorization: `Bearer ${a.credential}` });
    expect(answer).toMatchObject({ status: 200 });
    const signedIn = answer.body;
    expect(visitor.task).toEqual(signedIn.task);
    expect(visitor).toMatchObject({ reservation: null, eligibility: { canReserve: false, reason: "sign-in", message: "Sign in to take part." },
      actions: { reserve: { allowed: false, reason: "sign-in" }, submit: { allowed: false }, release: { allowed: false } } });
    expect(await listing()).toContain(task.id);
    expect((await get("capabilities")).body).toMatchObject({ publicBrowsing: true, adapters: expect.any(Array) });
  });

  it("names the files, and gives nothing away that could confirm a guess about their content", async () => {
    const task = await listed({ inputs: [{ name: "prices.csv", format: "csv", content: "a,b\n1,2\n" }], work: { access: "open" } });
    const visitor = (await get(`discovery/${task.id}`)).body.task;
    const signedIn = (await get(`discovery/${task.id}`, { authorization: `Bearer ${a.credential}` })).body.task;
    const { sha256, ...rest } = signedIn.materials[0];
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(visitor.materials).toEqual([{ id: rest.id, kind: rest.kind, name: "prices.csv", sizeBytes: 8 }]);
    expect(JSON.stringify([visitor, (await get("discovery")).body])).not.toContain(sha256);
  });

  it("never names the sponsor or a participant", async () => {
    const task = await listed();
    const text = JSON.stringify([(await get("discovery")).body, (await get(`discovery/${task.id}`)).body]);
    for (const who of [sponsor, a]) expect(text).not.toContain(who.id);
  });

  it("asks somebody to sign in before proposing", async () => {
    const task = await listed({ capacity: 1, participation: { mode: "assigned", reservationMinutes: 60 } as AgreementDraft["participation"] });
    expect((await get(`discovery/${task.id}`)).body).toMatchObject({ eligibility: { reason: "sign-in", message: "Sign in to send the sponsor a proposal." }, actions: { propose: { allowed: false, reason: "sign-in" } } });
  });

  it("hides what is not open: drafts, unfunded and refunded tasks, and those past their deadline on the chain", async () => {
    const open = await listed();
    const unfunded = await listed({ unfunded: true });
    const refunded = await listed();
    await pool.query("INSERT INTO vector_competitive_chain_observations (task_id, block_number, block_hash, status) VALUES ($1, 11, $2, 3)", [refunded.id, `0x${"ab".repeat(32)}`]);
    const ids = await listing();
    expect(ids).toContain(open.id);
    for (const task of [unfunded, refunded]) {
      expect(ids).not.toContain(task.id);
      expect(await get(`discovery/${task.id}`)).toMatchObject({ status: 404 });
    }
    const deadline = Date.parse(open.draft.submissionDeadline!) / 1000;
    await pool.query(`INSERT INTO vector_competitive_chain_clock (chain_id, head_number, head_timestamp, observed_at) VALUES ($1, 100, $2, clock_timestamp())
      ON CONFLICT (chain_id) DO UPDATE SET head_timestamp = excluded.head_timestamp, observed_at = excluded.observed_at`, [stubProfileV4.chainId, Math.floor(deadline) + 60]);
    expect(await listing()).not.toContain(open.id);
    expect(await get(`discovery/${open.id}`)).toMatchObject({ status: 404 });
    await pool.query("DELETE FROM vector_competitive_chain_clock");
  });

  it("works while the chain cannot be reached, because it never asks the chain", async () => {
    const task = await listed();
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", "http://127.0.0.1:1");
    expect(await listing()).toContain(task.id);
    expect(await get(`discovery/${task.id}`)).toMatchObject({ status: 200 });
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
  });

  it("opens nothing else: no files, no agreement record, no account data and no changes", async () => {
    const task = await listed();
    for (const path of [`discovery/${task.id}/manifest`, `discovery/${task.id}/inputs/${task.id}`, "tasks", `tasks/${task.id}`, `tasks/${task.id}/materials`, "notifications", "participation", "wallet", `reviews/${task.id}`, `settlements/${task.id}`, "discovery/none", "elsewhere"]) {
      expect(await get(path), path).toMatchObject({ status: 401 });
    }
    expect(await get(`discovery/${task.id}/reserve`, {}, "POST")).toMatchObject({ status: 401 });
    expect(await get("discovery?owner=1")).toMatchObject({ status: 400 });
  });

  it("treats an ended session as a visitor, and still refuses a credential that is not valid", async () => {
    const task = await listed();
    expect(await get(`discovery/${task.id}`, { cookie: `vector_pilot_session=${"x".repeat(43)}` })).toMatchObject({ status: 200, body: { eligibility: { reason: "sign-in" } } });
    expect(await get(`discovery/${task.id}`, { cookie: `vector_pilot_session=${a.session}` })).toMatchObject({ status: 200, body: { eligibility: { reason: "wallet-required" } } });
    await pool.query("UPDATE vector_marketplace_credentials SET revoked_at = clock_timestamp() WHERE user_id = $1", [a.id]);
    expect(await get(`discovery/${task.id}`, { authorization: `Bearer ${a.credential}` })).toMatchObject({ status: 401 });
    expect(await get("discovery", { authorization: "Bearer nothing" })).toMatchObject({ status: 401 });
  });

  it("limits each address, and all visitors together, without slowing signed-in accounts", async () => {
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", '{"discovery":2}');
    vi.stubEnv("VECTOR_TRUSTED_PROXY_HOPS", "1");
    const from = (address: string) => get("capabilities", { "x-forwarded-for": address });
    // A minute may end between two of these requests; the window then starts again, so the refusal comes later but always comes.
    const refused = async (request: () => ReturnType<typeof get>, atMost: number) => {
      for (let sent = 1; sent <= atMost; sent += 1) { const answer = await request(); if (answer.status === 429) return { sent, answer }; }
      throw new Error(`Not refused after ${atMost} requests.`);
    };
    const first = await refused(() => from("203.0.113.7"), 6);
    expect(first.sent).toBeGreaterThan(2);
    expect(Number(first.answer.retry)).toBeGreaterThan(0);
    expect(await from("203.0.113.8")).toMatchObject({ status: 200 });
    let last = 0;
    expect((await refused(() => from(`198.51.100.${last += 1}`), 90)).sent).toBeGreaterThan(30);
    expect(await get("notifications", { cookie: `vector_pilot_session=${a.session}` })).toMatchObject({ status: 200 });
  });
});
