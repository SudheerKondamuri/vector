import { handleHistoricalFixture } from "../support/legacy-pilot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { handlePilotRequest } from "../../lib/pilot-server/http";
import { handleVectorRequest } from "../../lib/vector/http";
import { getPilotStore, sha256 } from "../../lib/pilot-server/store";
import { runCli } from "../../cli/vector";

// This suite exercises the retired legacy surface, so it re-enables legacy writes explicitly (see lib/platform/legacy.ts).
process.env.VECTOR_LEGACY_WRITES = "enabled";

const origin = "http://localhost:3000";
let directory: string;
const request = (path: string, method = "GET", body?: unknown, headers: HeadersInit = {}, api = "pilot", historical = false) => {
  const handler = api === "vector" ? handleVectorRequest : historical ? handleHistoricalFixture : handlePilotRequest;
  return handler(new Request(`${origin}/api/${api}${path}`, {
    method, headers: { ...(method === "GET" ? {} : { origin, "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
};
async function account(name: string) {
  const response = await request("/auth/register", "POST", { name, email: `${name}@example.test`, password: "pilot test password 123" });
  expect(response.status).toBe(201);
  return { id: (await response.json()).user.id as string, cookie: response.headers.get("set-cookie")!.split(";")[0] };
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
async function issue(cookie: string, scopes = ["tasks:read", "reservations:write", "submissions:write", "submissions:read"]) {
  const response = await request("/auth/api-tokens", "POST", { name: "External CLI", scopes, expiresInDays: 1 }, { cookie });
  expect(response.status).toBe(201);
  const credential = await response.json() as { id: string; token: string };
  expect(credential.token).toMatch(/^vec_ext_[A-Za-z0-9_-]{43}$/);
  return credential;
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vector-api-credentials-"));
  vi.stubEnv("VECTOR_DATA_DIR", directory);
  vi.stubEnv("VECTOR_APP_ORIGIN", origin);
  vi.stubEnv("VECTOR_INVITE_ONLY", "false");
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); });

describe("external marketplace credentials", () => {
  it("supports two owners, scoped CLI/API authentication and independent revocation", async () => {
    const first = await account("first"), second = await account("second");
    const a = await issue(first.cookie), b = await issue(first.cookie), c = await issue(second.cookie);
    const headers = bearer(a.token);
    const metadata = await (await request("/auth/api-tokens", "GET", undefined, { cookie: first.cookie })).json();
    expect(metadata.tokens.map((item: { id: string }) => item.id)).toEqual([a.id, b.id]);
    expect(metadata.tokens[0]).toMatchObject({ scopes: expect.arrayContaining(["tasks:read"]), expiresAt: expect.any(String) });
    expect(JSON.stringify(metadata)).not.toContain(a.token);
    expect(JSON.stringify(await getPilotStore().read())).not.toContain(a.token);
    expect((await request(`/auth/api-tokens/${a.id}`, "POST", {}, { cookie: second.cookie })).status).toBe(404);
    const output: string[] = [];
    expect(await runCli(["task", "list"], { env: { VECTOR_TOKEN: a.token, VECTOR_CREDENTIALS: join(directory, "cli.json") },
      stdout: value => output.push(value), stderr: value => output.push(value),
      fetch: (input, init) => handlePilotRequest(new Request(input, init)) })).toBe(0);
    expect(output.join("")).not.toContain(a.token);
    expect((await request("/marketplace/tasks", "GET", undefined, headers)).status).toBe(200);
    expect((await request(`/auth/api-tokens/${a.id}`, "POST", {}, { cookie: first.cookie })).status).toBe(200);
    expect((await request("/marketplace/tasks", "GET", undefined, headers)).status).toBe(401);
    for (const credential of [b, c]) expect((await request("/marketplace/tasks", "GET", undefined, bearer(credential.token))).status).toBe(200);
    const events = (await getPilotStore().read()).events;
    expect(events.some(event => event.type === "auth.api-token-revoked" && event.message.includes(a.id))).toBe(true);
  });

  it("rejects privileged routes, insufficient scope, expired and legacy tokens", async () => {
    const owner = await account("owner");
    const { token } = await issue(owner.cookie, ["tasks:read"]);
    for (const [api, path, method] of [
      ["pilot", "/auth/api-tokens", "GET"], ["pilot", "/auth/api-tokens", "POST"],
      ["pilot", "/admin/reviewers", "GET"], ["pilot", "/tasks", "POST"],
      ["pilot", "/tasks/task-123456/reserve", "POST"],
      ["pilot", "/tasks/task-123456/escrow-intent", "POST"],
      ["vector", "/profile/challenge", "POST"], ["vector", "/tasks/task-123456/plan", "POST"],
      ["vector", "/tasks/task-123456/transactions", "POST"],
    ]) expect((await request(path, method, method === "GET" ? undefined : {}, bearer(token), api)).status).toBe(403);
    const legacy = `vec_${randomBytes(32).toString("base64url")}`;
    await getPilotStore().mutate(state => state.apiTokens.push({ id: "legacy-token", userId: owner.id, tokenHash: sha256(legacy), prefix: legacy.slice(0, 12), name: "Legacy", createdAt: new Date().toISOString() }));
    for (const api of ["pilot", "vector"]) expect((await request("/tasks", "GET", undefined, bearer(legacy), api)).status).toBe(401);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_001);
    expect((await request("/marketplace/tasks", "GET", undefined, bearer(token))).status).toBe(401);
  });
});

it("shares historical participation across rotated keys and exposes only the operator's own results", async () => {
  const sponsor = await account("sponsor"), operator = await account("operator"), other = await account("other");
  const a = await issue(operator.cookie), b = await issue(operator.cookie), sponsored = await issue(sponsor.cookie), competitor = await issue(other.cookie);
  const input = {
    title: "Scoped marketplace task", description: "A published task with private artifacts.",
    fixture: "external", repoUrl: "https://example.test/project.git", baseCommit: "a".repeat(40), target: "Target.run",
    scopePaths: ["src/Target.sol"], constraints: "Preserve behavior and ABI.", minImprovementPct: 10,
    deadline: new Date(Date.now() + 86_400_000).toISOString(), maxSubmissions: 1, priceUsd: 100, operatorRewardUsd: 50,
    paymentTerms: "Recorded separately.", reviewTerms: "Sponsor checks the evidence.", inviteEmails: [],
  };
  const created = await request("/tasks", "POST", input, { cookie: sponsor.cookie });
  expect(created.status).toBe(201);
  const taskPath = `/tasks/${(await created.json()).task.id}`;
  expect((await request(`${taskPath}/materials`, "GET", undefined, bearer(sponsored.token))).status).toBe(404);
  expect((await request(`${taskPath}/publish`, "POST", {}, { cookie: sponsor.cookie }, "pilot", true)).status).toBe(200);
  expect((await request(`${taskPath}/materials`, "GET", undefined, bearer(a.token))).status).toBe(404);
  expect(await (await request("/marketplace/tasks", "GET", undefined, bearer(a.token))).json()).toEqual({ tasks: [] });
  expect((await request(`${taskPath}/reserve`, "POST", {}, bearer(a.token))).status).toBe(410);

  const reserve = (token: string) => request(`${taskPath}/reserve`, "POST", {}, bearer(token), "pilot", true);
  const reservations = await Promise.all([reserve(a.token), reserve(b.token)]);
  expect(reservations.map(response => response.status)).toEqual([200, 200]);
  const [first, second] = await Promise.all(reservations.map(response => response.json()));
  expect(first.reservation.id).toBe(second.reservation.id);
  const materials = await (await request(`${taskPath}/materials`, "GET", undefined, bearer(a.token))).json();
  expect(materials.task.baseCommit).toBe(input.baseCommit);
  expect(materials.task).not.toHaveProperty("ledger");
  expect((await request(`${taskPath}/materials`, "GET", undefined, bearer(competitor.token))).status).toBe(404);
  expect((await reserve(competitor.token)).status).toBe(409);
  const patch = "diff --git a/src/Target.sol b/src/Target.sol\n--- a/src/Target.sol\n+++ b/src/Target.sol\n@@ -1 +1 @@\n-contract Target {}\n+contract Target { uint256 value; }\n";
  const submitted = await request(`${taskPath}/submissions`, "POST", { patch, baseCommit: input.baseCommit, method: "Test", computeUsd: 0, effortMinutes: 2 }, bearer(b.token), "pilot", true);
  expect(submitted.status).toBe(201);
  const submissionPath = `/submissions/${(await submitted.json()).submission.id}`;
  const report = { environment: "Local fixture", checks: [{ name: "behavior", passed: true, detail: "fixture" }], metrics: [{ name: "measure", baseline: 100, candidate: 70 }], logs: ["Fixture log"], replayCommand: "forge test", limitations: ["Operator report"] };
  expect((await request(`${submissionPath}/report`, "POST", report, { cookie: operator.cookie })).status).toBe(200);
  expect(await (await request(`${submissionPath}/artifact`, "GET", undefined, bearer(a.token))).text()).toBe(patch);
  expect((await (await request(`${submissionPath}/evidence`, "GET", undefined, bearer(b.token))).json()).evidence.source).toBe("external-report");
  for (const credential of [competitor, sponsored]) {
    for (const suffix of ["", "/artifact", "/evidence"]) expect((await request(submissionPath + suffix, "GET", undefined, bearer(credential.token))).status).toBe(404);
  }
  expect((await request(`${submissionPath}/artifact`, "GET", undefined, { cookie: sponsor.cookie })).status).toBe(200);
  expect((await request(submissionPath, "GET", undefined, { ...bearer(sponsored.token), cookie: sponsor.cookie })).status).toBe(404);
});

it("requires a human administrator to grant or revoke verified reviewer authority and keeps history", async () => {
  const admin = await account("admin"), reviewer = await account("reviewer");
  const grant = { email: "reviewer@example.test" };
  await getPilotStore().mutate(state => { state.users.find(user => user.id === admin.id)!.role = "admin"; });
  const adminCredential = await issue(admin.cookie);
  expect((await request("/admin/reviewers", "POST", grant, { cookie: reviewer.cookie })).status).toBe(403);
  expect((await request("/admin/reviewers", "POST", grant, bearer(adminCredential.token))).status).toBe(403);
  expect((await request("/admin/reviewers", "POST", { email: "admin@example.test" }, { cookie: admin.cookie })).status).toBe(409);
  expect((await request("/admin/reviewers", "POST", grant, { cookie: admin.cookie })).status).toBe(201);
  expect((await request("/admin/reviewers", "POST", grant, { cookie: admin.cookie })).status).toBe(201);
  expect((await request(`/admin/reviewers/${reviewer.id}`, "DELETE", {}, { cookie: reviewer.cookie })).status).toBe(403);
  expect((await request(`/admin/reviewers/${reviewer.id}`, "DELETE", {}, { cookie: admin.cookie })).status).toBe(200);
  const grants = (await (await request("/admin/reviewers", "GET", undefined, { cookie: admin.cookie })).json()).grants;
  expect(grants).toEqual([expect.objectContaining({ userId: reviewer.id, grantedBy: admin.id, revokedBy: admin.id, revokedAt: expect.any(String) })]);
  const events = (await getPilotStore().read()).events.filter(event => event.type.startsWith("reviewer."));
  expect(events.map(event => event.type)).toEqual(["reviewer.granted", "reviewer.revoked"]);
  expect(events.every(event => event.accountId === admin.id && event.message.includes(reviewer.id))).toBe(true);
});
