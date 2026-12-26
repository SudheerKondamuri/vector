/**
 * The /api/marketplace/v2 router driven with real `Request` objects: routing, same-origin enforcement for human writes,
 * credential scopes, body limits, the `{error, code}` envelope with `Retry-After`, and the participant, sponsor, reviewer
 * and wallet routes end to end. PostgreSQL is real; the chain is the loopback stub in tests/support/stub-chain.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { evaluatePure } from "../../lib/verification/engine";
import { poolFor } from "../../lib/platform/database";
import { appoint, disposableSchema, fixtureWallet, person, seedPeople, seedTask, testDatabaseUrl } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfile } from "../support/stub-chain";

const origin = "http://127.0.0.1:3000";
const api = "/api/marketplace/v2";
const deliverables = [{ name: "answer.json", format: "json" }];
const criteria = [{ id: "shape", method: "artifact-format@1", deliverable: "answer.json" }];
const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
type Options = { method?: string; token?: string; body?: unknown; headers?: Record<string, string>; sameOrigin?: boolean };

/** Sends a request as a browser session (cookie, same-origin header on writes) or as an agent (Bearer credential). */
async function call(path: string, { method = "GET", token, body, headers = {}, sameOrigin = true }: Options = {}) {
  const external = token?.startsWith("vec_ext_");
  const auth: Record<string, string> = !token ? {} : external ? { authorization: `Bearer ${token}` } : { cookie: `vector_pilot_session=${token}` };
  const response = await handleCompetitiveRequest(new Request(origin + path, {
    method,
    headers: { ...auth, ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(method !== "GET" && !external && sameOrigin ? { origin } : {}), ...headers },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  }));
  const download = response.headers.has("content-disposition");
  const data = download ? Buffer.from(await response.arrayBuffer()) : await response.json();
  return { status: response.status, headers: response.headers, body: data };
}

describe.skipIf(!testDatabaseUrl)("competitive HTTP router on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("http-sponsor");
  const primary = person("http-primary", true);
  const backup = person("http-backup", true);
  const agent = person("http-agent");
  const limited = person("http-limited");
  const outsider = person("http-outsider");
  const linker = person("http-linker");

  async function listed(options: { inputs?: { name: string; format: string; content: string }[]; participation?: { cooldownMinutes?: number } } = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria, ...options });
    await mirrorEscrow(chain, pool, task);
    return task;
  }
  const fresh = async (id: string) => { const who = person(`${id}-${randomUUID().slice(0, 8)}`); await seedPeople([who]); return who; };

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "router"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_APP_ORIGIN", origin);
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, limited, outsider, linker]);
    await seedPeople([agent], ["tasks:read", "reservations:write", "submissions:read", "submissions:write"]);
    for (const who of [agent, limited, outsider]) {
      await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2)", [who.id, fixtureWallet(who.id)]);
    }
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => { chain.reset(); vi.stubEnv("VECTOR_APP_ORIGIN", origin); vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", undefined); vi.stubEnv("VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS", undefined); });

  describe("routing and envelopes", () => {
    it("authenticates first and answers unknown routes and methods with a private 404 envelope", async () => {
      const anonymous = await call(`${api}/discovery`);
      expect(anonymous).toMatchObject({ status: 401, body: { code: "unauthenticated", error: expect.any(String) } });
      expect(anonymous.headers.get("cache-control")).toBe("private, no-store");
      expect(anonymous.headers.get("x-content-type-options")).toBe("nosniff");
      expect(anonymous.headers.get("vary")).toBe("Cookie, Authorization");
      for (const authorization of ["Bearer not-a-credential", "Basic abc", `Bearer vec_ext_${"a".repeat(10)}`]) {
        expect((await call(`${api}/discovery`, { headers: { authorization } })).body).toMatchObject({ code: "unauthenticated" });
      }
      const unknown = `vec_ext_${randomBytes(32).toString("base64url").slice(0, 43)}`;
      expect(await call(`${api}/discovery`, { token: unknown })).toMatchObject({ status: 401, body: { error: expect.stringMatching(/invalid, expired or revoked/) } });

      const id = randomUUID();
      const notFound = [
        [`${api}/nothing`, "GET"], ["/api/marketplace/v3/discovery", "GET"], [`${api}/tasks//inputs`, "GET"], [`${api}/tasks/${id}/inputs/${id}/extra`, "GET"],
        [`${api}/discovery/not-a-uuid`, "GET"], [`${api}/discovery`, "PUT"], [`${api}/discovery/${id}/reserve`, "GET"], [`${api}/discovery/${id}/unknown`, "POST"],
        [`${api}/participation`, "POST"], [`${api}/submissions/not-a-uuid`, "GET"], [`${api}/settlements/${id}/plan`, "GET"], [`${api}/wallet/link`, "GET"],
        [`${api}/wallet`, "DELETE"], [`${api}/notifications/read`, "GET"], [`${api}/tasks/not-a-uuid`, "GET"], [`${api}/tasks/${id}/manifest`, "POST"],
        [`${api}/tasks/${id}/unknown`, "GET"], [`${api}/capabilities/x`, "GET"],
      ] as const;
      for (const [path, method] of notFound) {
        const result = await call(path, { method, token: outsider.session, ...(method === "GET" ? {} : { body: {} }) });
        expect([path, method, result.status, result.body.code]).toEqual([path, method, 404, "not-found"]);
      }
      expect((await call(`${api}/capabilities`, { token: agent.credential })).body.adapters.map((item: { id: string }) => item.id)).toContain("artifact-format@1");
    });

    it("rejects unsupported media types, malformed or ambiguous JSON, unknown fields and oversized bodies", async () => {
      const task = await listed();
      const reserve = `${api}/discovery/${task.id}/reserve`;
      expect(await call(reserve, { method: "POST", token: agent.credential, body: "{}", headers: { "content-type": "text/plain" } }))
        .toMatchObject({ status: 415, body: { code: "unsupported-media-type" } });
      for (const body of ["{", "[]", '{"manifestHash":"a","manifestHash":"b"}', "\"text\""]) {
        expect(await call(reserve, { method: "POST", token: agent.credential, body })).toMatchObject({ status: 400, body: { code: "invalid-request" } });
      }
      expect(await call(reserve, { method: "POST", token: agent.credential, body: { manifestHash: task.manifestHash, extra: 1 } }))
        .toMatchObject({ status: 400, body: { code: "invalid-request", fields: { extra: "Unsupported field." } } });
      expect(await call(reserve, { method: "POST", token: agent.credential, body: JSON.stringify({ manifestHash: "x".repeat(300 * 1024) }) }))
        .toMatchObject({ status: 413, body: { code: "payload-too-large" } });
      expect(await call(reserve, { method: "POST", token: agent.credential, body: "{}", headers: { "content-length": "999999999" } }))
        .toMatchObject({ status: 413 });
      expect((await pool.query("SELECT FROM vector_competitive_reservations WHERE task_id = $1", [task.id])).rowCount).toBe(0);
    });
  });

  describe("authority", () => {
    it("requires a same-origin request for every human write and accepts credentials without one", async () => {
      const task = await listed();
      const release = `${api}/discovery/${task.id}/release`;
      const refused = { status: 403, body: { code: "forbidden", error: `This request came from another address. Open Vector at ${origin}.` } };
      expect(await call(release, { method: "POST", token: outsider.session, body: {}, sameOrigin: false })).toMatchObject(refused);
      expect(await call(release, { method: "POST", token: outsider.session, body: {}, sameOrigin: false, headers: { origin: "http://evil.example" } })).toMatchObject(refused);
      expect(await call(release, { method: "POST", token: outsider.session, body: {}, headers: { "sec-fetch-site": "cross-site" } })).toMatchObject(refused);
      expect(await call(release, { method: "POST", token: outsider.session, body: {} })).toMatchObject({ status: 200, body: { released: false } });
      expect(await call(release, { method: "POST", token: agent.credential, body: {} })).toMatchObject({ status: 200, body: { released: false } });
      // Reads need no origin.
      expect((await call(`${api}/participation`, { token: outsider.session })).status).toBe(200);

      // A misconfigured canonical origin refuses writes; without one, only a loopback Host is trusted.
      vi.stubEnv("VECTOR_APP_ORIGIN", `${origin}/path`);
      expect(await call(release, { method: "POST", token: outsider.session, body: {} })).toMatchObject({ status: 403, body: { error: expect.stringMatching(/VECTOR_APP_ORIGIN is not an origin/) } });
      vi.stubEnv("VECTOR_APP_ORIGIN", undefined);
      expect((await call(release, { method: "POST", token: outsider.session, body: {}, headers: { host: "127.0.0.1:3000" } })).status).toBe(200);
      expect(await call(release, { method: "POST", token: outsider.session, body: {}, headers: { host: "vector.example" } })).toMatchObject({ status: 403, body: { error: expect.stringMatching(/does not know its own address/) } });
    });

    it("enforces credential scopes and keeps human-only routes away from credentials", async () => {
      const task = await listed();
      const id = randomUUID();
      expect(await call(`${api}/discovery/${task.id}/reserve`, { method: "POST", token: limited.credential, body: { manifestHash: task.manifestHash } }))
        .toMatchObject({ status: 403, body: { code: "forbidden", error: expect.stringMatching(/lacks the required marketplace permission/) } });
      const human = [
        [`${api}/wallet`, "GET"], [`${api}/wallet/challenge`, "POST"], [`${api}/appointments`, "GET"], [`${api}/tasks`, "GET"], [`${api}/tasks/${task.id}/funding`, "GET"],
        [`${api}/settlements/${id}/plan`, "POST"], [`${api}/reviews/${id}/nominate`, "POST"], [`${api}/reviews/${id}/finalize`, "POST"],
        [`${api}/reviews/${id}/corrections`, "POST"],
      ] as const;
      for (const [path, method] of human) {
        const result = await call(path, { method, token: agent.credential, ...(method === "POST" ? { body: {} } : {}) });
        expect([path, result.status, result.body.code]).toEqual([path, 403, "forbidden"]);
      }
      expect((await call(`${api}/settlements/${id}/plan`, { method: "POST", token: agent.credential, body: {} })).body.error).toBe("Settlement signing requires a human reviewer session.");
      expect((await call(`${api}/reviews/${id}/rule`, { method: "POST", token: agent.credential, body: {} })).body.error).toBe("Review decisions require a human session.");
    });

    it("reports throttling and cool-downs with Retry-After, and fails closed on malformed limits", async () => {
      const caller = await fresh("http-rate");
      vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", JSON.stringify({ discovery: 1 }));
      expect((await call(`${api}/discovery`, { token: caller.session })).status).toBe(200);
      const throttled = await call(`${api}/discovery`, { token: caller.credential });
      expect(throttled).toMatchObject({ status: 429, body: { code: "rate-limited" } });
      const retry = Number(throttled.headers.get("retry-after"));
      expect(retry).toBeGreaterThanOrEqual(1);
      expect(retry).toBeLessThanOrEqual(60);
      expect(throttled.body.retryAfter).toBe(retry);
      // Other classes keep their own budget.
      expect((await call(`${api}/participation`, { token: caller.session })).status).toBe(200);
      vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", "{not json");
      expect(await call(`${api}/participation`, { token: caller.session })).toMatchObject({ status: 503, body: { code: "unavailable" } });
      vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", undefined);

      const task = await listed({ participation: { cooldownMinutes: 2 } });
      const reserve = () => call(`${api}/discovery/${task.id}/reserve`, { method: "POST", token: agent.credential, body: { manifestHash: task.manifestHash } });
      expect((await reserve()).status).toBe(200);
      expect((await call(`${api}/discovery/${task.id}/release`, { method: "POST", token: agent.credential, body: {} })).body).toEqual({ released: true });
      const cooling = await reserve();
      expect(cooling).toMatchObject({ status: 429, body: { code: "reservation-cooldown" } });
      expect(Number(cooling.headers.get("retry-after"))).toBeGreaterThan(110);
    });
  });

  describe("workflows", () => {
    it("serves an agent's whole participation over HTTP", async () => {
      const task = await listed({ inputs: [{ name: "data.json", format: "json", content: "[7]" }] });
      const { rows: [input] } = await pool.query("SELECT id FROM vector_competitive_inputs WHERE task_id = $1", [task.id]);
      const token = agent.credential;
      expect((await call(`${api}/discovery`, { token })).body.tasks.some((item: { id: string }) => item.id === task.id)).toBe(true);
      expect((await call(`${api}/discovery/${task.id}`, { token })).body).toMatchObject({ task: { id: task.id }, reservation: null });
      expect((await call(`${api}/discovery/${task.id}/manifest`, { token })).status).toBe(404);
      const reserved = await call(`${api}/discovery/${task.id}/reserve`, { method: "POST", token, body: { manifestHash: task.manifestHash } });
      expect(reserved).toMatchObject({ status: 200, body: { reservation: { taskId: task.id, state: "active" } } });

      const manifest = await call(`${api}/discovery/${task.id}/manifest`, { token });
      expect(manifest.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(manifest.headers.get("content-disposition")).toBe(`attachment; filename="vector-manifest-${task.id}.json"`);
      expect(manifest.headers.get("x-vector-manifest-sha256")).toBe(task.manifestHash);
      expect(JSON.parse(manifest.body.toString())).toMatchObject({ taskId: task.id });
      const file = await call(`${api}/discovery/${task.id}/inputs/${input.id}`, { token });
      expect([file.headers.get("content-type"), file.body.toString()]).toEqual(["application/octet-stream", "[7]"]);

      const submission = { manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", base64: Buffer.from("[1]").toString("base64") }] };
      const created = await call(`${api}/discovery/${task.id}/submissions`, { method: "POST", token, body: submission });
      expect(created).toMatchObject({ status: 201, body: { created: true, submission: { taskId: task.id, operatorId: agent.id } } });
      const id = created.body.submission.id;
      expect(await call(`${api}/discovery/${task.id}/submissions`, { method: "POST", token, body: submission })).toMatchObject({ status: 200, body: { created: false } });
      while (await runCompetitiveJob(database, { workerId: "http-test", engine })) { /* drain */ }

      expect((await call(`${api}/submissions/${id}`, { token })).body).toMatchObject({ submission: { id }, job: { status: "complete" } });
      expect((await call(`${api}/submissions/${id}/evidence`, { token })).body).toMatchObject({ manifest: { taskId: task.id }, inputs: [] });
      const artifact = await call(`${api}/submissions/${id}/artifacts/answer.json`, { token });
      expect([artifact.headers.get("content-type"), artifact.body.toString()]).toEqual(["application/octet-stream", "[1]"]);
      expect((await call(`${api}/submissions/${id}/artifacts/missing.json`, { token })).status).toBe(404);
      expect((await call(`${api}/submissions/${id}`, { token: outsider.credential })).status).toBe(404);
      expect(await call(`${api}/submissions/${id}/retry`, { method: "POST", token, body: { reason: "The worker host was repaired." } })).toMatchObject({ status: 409, body: { code: "conflict" } });
      expect((await call(`${api}/submissions/${id}/retry`, { method: "POST", token, body: { reason: "short" } })).status).toBe(400);

      expect((await call(`${api}/participation`, { token })).body.reservations.find((item: { taskId: string }) => item.taskId === task.id)).toMatchObject({ submissionId: id, state: "consumed" });
      expect((await call(`${api}/settlements/${task.id}`, { token })).body).toMatchObject({ status: "confirmed" });
      expect((await call(`${api}/settlements/${task.id}/reconcile`, { method: "POST", token, body: {} })).body).toMatchObject({ status: "confirmed", reconciliation: { complete: false } });
      expect((await call(`${api}/settlements/${task.id}`, { token: outsider.credential })).status).toBe(404);
      // The reviewer-timeout refund is executable by any party, but only once both reviewer windows have ended.
      expect(await call(`${api}/settlements/${task.id}/fallback`, { method: "POST", token, body: {} })).toMatchObject({ status: 409, body: { code: "fallback-not-available" } });
      // An agreement that its reviewers settle has nothing for the sponsor to sign, and an agent can never sign for the sponsor.
      for (const action of ["announce", "release"]) {
        expect(await call(`${api}/settlements/${task.id}/${action}`, { method: "POST", token, body: {} })).toMatchObject({ status: 403 });
        expect(await call(`${api}/settlements/${task.id}/${action}`, { method: "POST", token: sponsor.session, body: {} })).toMatchObject({ status: 409, body: { code: "not-in-agreement" } });
      }
      // Corrections are a reviewer action: the sponsor is refused, and malformed requests are rejected before any lookup.
      const correction = { submissionId: randomUUID(), disposition: "re-execute", basis: "adapter-defect", reason: "The adapter misread a valid file." };
      expect((await call(`${api}/reviews/${task.id}/corrections`, { method: "POST", token: sponsor.session, body: correction })).status).toBe(403);
      expect(await call(`${api}/reviews/${task.id}/corrections`, { method: "POST", token: sponsor.session, body: { ...correction, basis: "taste" } })).toMatchObject({ status: 400, body: { code: "invalid-request" } });
      expect((await call(`${api}/settlements/${task.id}/fallback`, { method: "POST", token: outsider.credential, body: {} })).status).toBe(404);
      expect((await call(`${api}/reviews/${task.id}`, { token })).body).toMatchObject({ role: "participant", stage: "submission" });
      expect((await call(`${api}/reviews/${task.id}/history`, { token })).body).toMatchObject({ taskId: task.id, complete: true, review: { role: "participant" }, settlement: { status: "confirmed" } });
      expect(await call(`${api}/reviews/${task.id}/challenge`, { method: "POST", token, body: {} })).toMatchObject({ status: 400, body: { code: "invalid-request" } });
      expect((await call(`${api}/discovery/${task.id}/release`, { method: "POST", token, body: {} })).body).toEqual({ released: false });

      const inbox = await call(`${api}/notifications?unread=true`, { token });
      const done = inbox.body.notifications.find((item: { taskId: string; kind: string }) => item.taskId === task.id && item.kind === "verification-complete");
      expect(done).toMatchObject({ taskTitle: task.draft.title, readAt: null, message: expect.any(String) });
      expect((await call(`${api}/notifications/read`, { method: "POST", token, body: { ids: [done.id] } })).body).toEqual({ marked: 1 });
      expect((await call(`${api}/notifications/read`, { method: "POST", token, body: { ids: [done.id] } })).body).toEqual({ marked: 0 });
      expect((await call(`${api}/notifications?unread=true`, { token })).body.notifications.some((item: { id: string }) => item.id === done.id)).toBe(false);
      expect((await call(`${api}/notifications`, { token })).body.notifications.find((item: { id: string }) => item.id === done.id).readAt).not.toBeNull();
      expect((await call(`${api}/notifications/read`, { method: "POST", token, body: { ids: [] } })).status).toBe(400);
    });

    it("serves the sponsor's and reviewers' routes to humans", async () => {
      const task = await listed();
      expect((await call(`${api}/tasks/${task.id}/funding`, { token: sponsor.session })).body).toMatchObject({ status: "confirmed", enabled: true });
      expect(await call(`${api}/tasks/${task.id}/funding`, { method: "POST", token: sponsor.session, body: {} })).toMatchObject({ status: 409, body: { code: "conflict" } });
      expect((await call(`${api}/tasks/${task.id}/funding`, { token: outsider.session })).status).toBe(404);
      expect((await call(`${api}/tasks/${task.id}/submissions`, { token: sponsor.session })).body).toEqual({ submissions: [], criteria: task.draft.criteria });
      expect(await call(`${api}/tasks/${task.id}/assessments`, { method: "POST", token: sponsor.session, body: {} })).toMatchObject({ status: 400 });
      expect((await call(`${api}/tasks`, { token: sponsor.session })).body.tasks.some((item: { id: string }) => item.id === task.id)).toBe(true);
      const download = await call(`${api}/tasks/${task.id}/manifest`, { token: sponsor.session });
      expect(download.headers.get("x-vector-manifest-sha256")).toBe(task.manifestHash);

      for (const action of ["nominate", "counter", "assessment", "rule", "finalize"]) {
        const result = await call(`${api}/reviews/${task.id}/${action}`, { method: "POST", token: sponsor.session, body: {} });
        expect([action, result.status, result.body.code]).toEqual([action, 400, "invalid-request"]);
      }
      expect((await call(`${api}/settlements/${task.id}/plan`, { method: "POST", token: primary.session, body: {} })).status).toBe(403);

      const listing = await call(`${api}/appointments`, { token: primary.session });
      expect(listing.body.appointments.find((item: { id: string }) => item.id === task.id)).toMatchObject({ role: "primary", accepted: false });
      expect((await call(`${api}/appointments/${task.id}`, { token: primary.session })).body).toMatchObject({ manifestHash: task.manifestHash });
      expect((await call(`${api}/appointments/${task.id}`, { token: outsider.session })).status).toBe(404);
      await appoint(pool, task.id, backup.id);
      expect((await call(`${api}/tasks/${task.id}`, { token: sponsor.session })).body.task.reviewerAcceptance.primary).toBeNull();
      await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [primary.id, fixtureWallet(primary.id)]);
      expect((await call(`${api}/appointments/${task.id}`, { method: "POST", token: primary.session, body: { manifestHash: task.manifestHash } })).status).toBe(200);
      expect((await call(`${api}/appointments`, { token: primary.session })).body.appointments.find((item: { id: string }) => item.id === task.id).accepted).toBe(true);
      // The sponsor's task detail shows who has accepted (the backup was appointed directly in the fixture).
      const sponsorView = (await call(`${api}/tasks/${task.id}`, { token: sponsor.session })).body.task;
      expect(sponsorView.reviewerAcceptance.primary).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
      expect(sponsorView.reviewerAcceptance.backup).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    });

    it("links a wallet over HTTP using the request origin in the challenge", async () => {
      const account = privateKeyToAccount(generatePrivateKey());
      expect((await call(`${api}/wallet`, { token: linker.session })).body).toEqual({ address: null, agreements: 0, change: null, former: [], network: null });
      expect(await call(`${api}/wallet/challenge`, { method: "POST", token: linker.session, body: { address: "0x1234" } })).toMatchObject({ status: 400 });
      const challenge = await call(`${api}/wallet/challenge`, { method: "POST", token: linker.session, body: { address: account.address } });
      expect(challenge.body.message.startsWith(`${origin} requests verification`)).toBe(true);
      const linked = await call(`${api}/wallet/link`, { method: "POST", token: linker.session, body: { signature: await account.signMessage({ message: challenge.body.message }) } });
      expect(linked).toMatchObject({ status: 200, body: { address: account.address.toLowerCase() } });
      expect((await call(`${api}/wallet`, { token: linker.session })).body).toMatchObject({ address: account.address.toLowerCase(), change: null });
      expect(await call(`${api}/wallet/link`, { method: "POST", token: linker.session, body: { signature: "0x00" } })).toMatchObject({ status: 400 });
    });

    it("replaces and cancels over HTTP, for a signed-in person only", async () => {
      const old = privateKeyToAccount(generatePrivateKey());
      const mover = person("http-mover");
      await seedPeople([mover]);
      const post = (path: string, body: unknown, token = mover.session) => call(`${api}/wallet/${path}`, { method: "POST", token, body });
      const first = await post("challenge", { address: old.address });
      expect(first.body.replaces).toBeNull();
      expect((await post("link", { signature: await old.signMessage({ message: first.body.message }) })).status).toBe(200);
      const next = privateKeyToAccount(generatePrivateKey());
      const { body: { message, replaces } } = await post("challenge", { address: next.address });
      expect(replaces).toBe(old.address.toLowerCase());
      const signature = await next.signMessage({ message });
      for (const path of ["replace", "cancel"]) {
        expect(await post(path, {}, mover.credential), path).toMatchObject({ status: 403 });
        expect(await post(path, { surprise: true }), path).toMatchObject({ status: 400 });
        expect(await call(`${api}/wallet/${path}`, { token: mover.session }), path).toMatchObject({ status: 404 });
      }
      expect(await post("replace", {})).toMatchObject({ status: 400 });
      expect(await post("replace", { signature })).toMatchObject({ status: 400, body: { fields: { password: expect.any(String) } } });
      expect(await post("replace", { signature, password: "wrong" })).toMatchObject({ status: 403 });
      expect(await post("cancel", {})).toMatchObject({ status: 409 });
      expect(await post("replace", { signature, currentSignature: await old.signMessage({ message }) })).toMatchObject({ status: 200, body: { address: next.address.toLowerCase(), waits: false } });
      expect((await call(`${api}/wallet`, { token: mover.session })).body).toMatchObject({ address: next.address.toLowerCase(), former: [{ address: old.address.toLowerCase(), agreements: 0 }] });
    });
  });
});
