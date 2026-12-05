import { MARKETPLACE_SCOPES } from "../../lib/marketplace-access";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPilotStore } from "../../lib/pilot-server/store";
import { handleVectorRequest } from "../../lib/vector/http";
import { canonicalJson, sha256 } from "../../lib/vector/canonical";
import { consentTask, createSubmission, createTask, protocol, saveProfile, walletChallenge } from "../../lib/vector/service";
import { hexHash, taskPhase, validateVectorState } from "../../lib/vector/model";
import { getReferenceBundle } from "../../lib/pilot-verifier/reference";
import type { VectorProfile, VectorTask } from "../../lib/vector/types";

// This suite exercises the retired legacy surface, so it re-enables legacy writes explicitly (see lib/platform/legacy.ts).
process.env.VECTOR_LEGACY_WRITES = "enabled";

vi.mock("../../lib/vector/chain.ts", () => ({ synchronizeTask: vi.fn(async () => undefined), transactionPlan: vi.fn(async () => ({ action: "wallet_transaction", data: "0x" })), recordTransaction: vi.fn(async () => ({})) }));
const origin = "http://127.0.0.1:3000";
const ids = ["sponsor-account", "agent-account", "primary-reviewer", "backup-reviewer", "outsider-account"];
const wallets = ids.map((_, index) => privateKeyToAccount(`0x${(index + 1).toString(16).padStart(64, "0")}`));
const tokens = ids.map(() => randomBytes(32).toString("base64url"));
const externals = ids.map(() => `vec_ext_${randomBytes(32).toString("base64url")}`);
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vector-api-unit-"));
  for (const [key, value] of Object.entries({ NODE_ENV: "test", VECTOR_STORAGE: "json", VECTOR_DATA_DIR: directory, VECTOR_APP_ORIGIN: origin, VECTOR_CHAIN_ID: "31337", VECTOR_ESCROW_ADDRESS: `0x${"a".repeat(40)}`, VECTOR_TOKEN_ADDRESS: `0x${"b".repeat(40)}`, VECTOR_VERIFIER_IMAGE: "development-reference", VECTOR_POLICY_UNIT_SECONDS: "3600" })) vi.stubEnv(key, value);
  await getPilotStore().mutate(state => {
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 3600_000).toISOString();
    ids.forEach((id, index) => {
      state.users.push({ id, name: id, email: `${id}@example.test`, role: "member", createdAt: now, emailVerifiedAt: now, passwordHash: `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}` });
      state.sessions.push({ userId: id, tokenHash: sha256(tokens[index]), createdAt: now, expiresAt });
      state.marketplaceCredentials.push({ id: `api-token-${index}`, userId: id, name: "Test scoped credential", tokenHash: sha256(externals[index]), prefix: externals[index].slice(0, 16), scopes: [...MARKETPLACE_SCOPES], createdAt: now, expiresAt });
      const role: VectorProfile["role"] = index === 0 ? "sponsor" : index === 2 || index === 3 ? "reviewer" : "agent";
      protocol(state).profiles.push({ userId: id, name: id, walletAddress: wallets[index].address.toLowerCase(), role, conflictStatement: "Separate administratively reviewed test affiliation", updatedAt: now });
    });
    state.users.push({ ...state.users[0], id: "administrator", email: "administrator@example.test", role: "admin" });
    for (const userId of ids.slice(2, 4)) state.reviewerGrants.push({ userId, grantedBy: "administrator", grantedAt: now });
  });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(directory, { force: true, recursive: true }); });

function input() {
  return { title: "Optimize bounded sum", description: "Preserve the committed fixture behavior", deadline: new Date(Date.now() + 3600_000).toISOString(), minImprovementPct: 10, rewardAtomic: "10000000", primaryFeeAtomic: "1000000", backupFeeAtomic: "1000000", agentId: ids[1], primaryReviewerId: ids[2], backupReviewerId: ids[3] };
}
async function task(): Promise<VectorTask> { return (await createTask(input(), tokens[0])).task; }
async function reserved(): Promise<VectorTask> {
  const created = await task();
  await getPilotStore().mutate(state => {
    const current = protocol(state).tasks[0]; current.status = "reserved";
    current.chain = { escrowId: "1", blockNumber: "1", blockHash: `0x${"c".repeat(64)}`, status: 1, reserved: true, submitted: false, verification: 0, challenged: false, proposal: 0, primaryReviewed: false, backupReviewed: false };
  });
  return created;
}
async function request(path: string, method = "GET", value?: unknown, account = 0, headers: Record<string, string> = {}, external = false) {
  return handleVectorRequest(new Request(`${origin}/api/vector${path}`, { method, headers: { ...(external ? { authorization: `Bearer ${externals[account]}` } : { cookie: `vector_pilot_session=${tokens[account]}`, origin }), ...(method === "GET" ? {} : { "content-type": "application/json" }), ...headers }, ...(value === undefined ? {} : { body: typeof value === "string" ? value : JSON.stringify(value) }) }));
}

describe("canonical Vector HTTP authorization and mutation boundary", () => {
  it("requires authentication and hides unrelated task, snapshot and submission resources", async () => {
    const created = await reserved();
    const submission = await createSubmission(created.id, { patch: getReferenceBundle().patch, method: "External agent", manifestHash: created.manifestHash }, "artifact-first-key", tokens[1]);
    expect((await handleVectorRequest(new Request(`${origin}/api/vector/tasks`))).status).toBe(401);
    expect(await (await request("/tasks", "GET", undefined, 4)).json()).toEqual({ tasks: [] });
    for (const path of [`/tasks/${created.id}`, `/tasks/${created.id}/bundle`, `/submissions/${submission.submission!.id}`, `/submissions/${submission.submission!.id}/evidence`]) expect((await request(path, "GET", undefined, 4, {}, true)).status).toBe(404);
    expect((await request(`/submissions/${submission.submission!.id}`, "GET", undefined, 0, {}, true)).status).toBe(404);
    const read = await request(`/tasks/${created.id}`, "GET", undefined, 1, {}, true);
    expect(read.status).toBe(200); expect(read.headers.get("cache-control")).toContain("no-store");
    expect(JSON.stringify(await read.json())).not.toContain(tokens[2]);
  });
  it("keeps wallet operations human-only and enforces browser origins", async () => {
    const payload = { address: wallets[0].address };
    expect((await request("/profile/challenge", "POST", payload)).status).toBe(200);
    expect((await request("/profile/challenge", "POST", payload, 0, {}, true)).status).toBe(403);
    expect((await request("/profile/challenge", "POST", payload, 0, { origin: "https://cross-origin.example" })).status).toBe(403);
    expect((await request("/profile/challenge", "POST", payload, 0, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await request("/profile/challenge", "POST", payload, 0, { origin: "" })).status).toBe(403);
    expect((await request("/profile/challenge", "POST", payload, 0, { "content-type": "text/plain" })).status).toBe(415);
  });
  it("rejects duplicate keys, invalid Unicode, oversized bodies and unsupported fields before mutations", async () => {
    for (const raw of ['{"address":"a","address":"b"}', '{"address":"\\ud800"}', '{"address":NaN}']) expect((await request("/profile/challenge", "POST", raw)).status).toBe(400);
    expect((await request("/profile/challenge", "POST", { address: wallets[0].address, userId: ids[1] })).status).toBe(400);
    expect((await request("/profile/challenge", "POST", { address: "x".repeat(1024 * 1024) })).status).toBe(413);
    const invalidUtf8 = new Request(`${origin}/api/vector/profile/challenge`, { method: "POST", headers: { cookie: `vector_pilot_session=${tokens[0]}`, origin, "content-type": "application/json" }, body: Uint8Array.from([0xff, 0xfe]) });
    expect((await handleVectorRequest(invalidUtf8)).status).toBe(400);
    expect((await getPilotStore().read()).vector?.walletChallenges).toEqual([]);
  });
});

describe("wallet ownership and immutable task policy", () => {
  it("does not turn a wallet signature into reviewer authorization", async () => {
    const challenge = await walletChallenge({ address: wallets[4].address }, tokens[4]);
    const signature = await wallets[4].signMessage({ message: challenge.message });
    await expect(saveProfile({ challengeId: challenge.id, signature, role: "reviewer", conflictStatement: "Test disclosure" }, tokens[4])).rejects.toMatchObject({ status: 403 });
  });
  it("links only the signing wallet to the challenged account and consumes the nonce once", async () => {
    const challenge = await walletChallenge({ address: wallets[0].address }, tokens[0]);
    expect(challenge.message).toContain(`Account: ${ids[0]}`); expect(challenge.message).toContain(origin);
    const signature = await wallets[0].signMessage({ message: challenge.message });
    const payload = { challengeId: challenge.id, signature, role: "sponsor", conflictStatement: "Independent sponsor team" };
    await expect(saveProfile(payload, tokens[1])).rejects.toMatchObject({ status: 400 });
    await expect(saveProfile({ ...payload, signature: await wallets[1].signMessage({ message: challenge.message }) }, tokens[0])).rejects.toMatchObject({ status: 400 });
    expect((await saveProfile(payload, tokens[0])).profile.walletAddress).toBe(wallets[0].address.toLowerCase());
    await expect(saveProfile(payload, tokens[0])).rejects.toMatchObject({ status: 400 });
  });
  it("rejects expired wallet challenges and wallet changes during an active task", async () => {
    const challenge = await walletChallenge({ address: wallets[0].address }, tokens[0]);
    await getPilotStore().mutate(state => { protocol(state).walletChallenges[0].expiresAt = new Date(Date.now() - 1).toISOString(); });
    await expect(saveProfile({ challengeId: challenge.id, signature: await wallets[0].signMessage({ message: challenge.message }), role: "sponsor", conflictStatement: "Independent team" }, tokens[0])).rejects.toMatchObject({ status: 400 });
    await task();
    const fresh = privateKeyToAccount(`0x${"e".repeat(64)}`); const next = await walletChallenge({ address: fresh.address }, tokens[0]);
    await expect(saveProfile({ challengeId: next.id, signature: await fresh.signMessage({ message: next.message }), role: "sponsor", conflictStatement: "Independent team" }, tokens[0])).rejects.toMatchObject({ status: 409 });
  });
  it("commits adapter/input/limits and validates chronological deadlines independently of JSON key order", async () => {
    const created = await task(); expect(created.manifestHash).toBe(hexHash(created.manifest));
    expect(created.manifest.limits.patchBytes).toBe(100000); expect(created.manifest.adapter.sourceDigest).toMatch(/^sha256:/);
    const state = structuredClone((await getPilotStore().read()).vector!);
    state.tasks[0].manifest.deadlines = Object.fromEntries(Object.entries(state.tasks[0].manifest.deadlines).reverse()) as VectorTask["manifest"]["deadlines"];
    expect(() => validateVectorState(state)).not.toThrow();
    const deadline = Date.parse(created.manifest.deadlines.submission); created.status = "funded";
    expect(taskPhase(created, deadline - 1)).toBe("submission"); expect(taskPhase(created, deadline)).toBe("verification");
    state.tasks[0].manifest.acceptance.minImprovementPct++;
    expect(() => validateVectorState(state)).toThrow(/commitment/);
    const invalid = structuredClone((await getPilotStore().read()).vector!); invalid.tasks[0].manifest.deadlines.verification = invalid.tasks[0].manifest.deadlines.submission; invalid.tasks[0].manifestHash = hexHash(invalid.tasks[0].manifest);
    expect(() => validateVectorState(invalid)).toThrow(/deadlines/);
  });
  it("requires sponsor role, four distinct participants and reviewer consent to the exact frozen manifest", async () => {
    await expect(createTask(input(), tokens[4])).rejects.toMatchObject({ status: 400 });
    await expect(createTask({ ...input(), backupReviewerId: ids[2] }, tokens[0])).rejects.toMatchObject({ status: 400 });
    const created = await task();
    await expect(consentTask(created.id, { manifestHash: created.manifestHash }, tokens[0])).rejects.toMatchObject({ status: 403 });
    await expect(consentTask(created.id, { manifestHash: `0x${"0".repeat(64)}` }, tokens[2])).rejects.toMatchObject({ status: 409 });
    await consentTask(created.id, { manifestHash: created.manifestHash }, tokens[2]); await consentTask(created.id, { manifestHash: created.manifestHash }, tokens[2]);
    const confirmed = await consentTask(created.id, { manifestHash: created.manifestHash }, tokens[3]);
    expect(confirmed.task.consents).toHaveLength(2); expect(confirmed.task.manifestHash).toBe(created.manifestHash);
  });
});

describe("one final artifact and scoped idempotency", () => {
  it("serializes repeated uploads, returns the same submission and rejects changed or second artifacts", async () => {
    const created = await reserved(); const payload = { patch: getReferenceBundle().patch, method: "Measured loop optimization", manifestHash: created.manifestHash };
    const replies = await Promise.all([0, 1].map(() => request(`/tasks/${created.id}/submissions`, "POST", payload, 1, { "idempotency-key": "same-artifact-key" }, true)));
    expect(replies.map(reply => reply.status)).toEqual([201, 201]);
    const results = await Promise.all(replies.map(reply => reply.json())); expect(results[0].submission.id).toBe(results[1].submission.id);
    await expect(createSubmission(created.id, { ...payload, method: "Changed method" }, "same-artifact-key", tokens[1])).rejects.toMatchObject({ status: 409 });
    await expect(createSubmission(created.id, payload, "different-artifact-key", tokens[1])).rejects.toMatchObject({ status: 409 });
    await expect(createSubmission(created.id, payload, "different-artifact-key", tokens[0])).rejects.toMatchObject({ status: 403 });
    const state = await getPilotStore().read(); expect(state.vector?.idempotency).toHaveLength(1);
    expect(state.vector?.tasks[0].submission?.artifactHash).toBe(sha256(payload.patch));
  });
  it("requires confirmed reservation and exact policy before accepting an artifact", async () => {
    const created = await task(); const payload = { patch: getReferenceBundle().patch, method: "External agent", manifestHash: created.manifestHash };
    await expect(createSubmission(created.id, payload, "first-artifact-key", tokens[1])).rejects.toMatchObject({ status: 409 });
    await expect(createSubmission(created.id, { ...payload, manifestHash: "wrong" }, "first-artifact-key", tokens[1])).rejects.toMatchObject({ status: 409 });
    expect(canonicalJson((await getPilotStore().read()).vector!.tasks[0].manifest)).toBe(canonicalJson(created.manifest));
  });
  it("closes exactly at the submission deadline while preserving successful idempotent retries", async () => {
    const created = await reserved(); const payload = { patch: getReferenceBundle().patch, method: "External agent", manifestHash: created.manifestHash };
    const cutoff = Date.parse(created.manifest.deadlines.submission);
    const clock = vi.spyOn(Date, "now").mockReturnValue(cutoff);
    await expect(createSubmission(created.id, payload, "cutoff-artifact-key", tokens[1])).rejects.toMatchObject({ status: 409 });
    clock.mockRestore();
    const original = await createSubmission(created.id, payload, "cutoff-artifact-key", tokens[1]);
    vi.spyOn(Date, "now").mockReturnValue(cutoff + 1);
    const retried = await createSubmission(created.id, payload, "cutoff-artifact-key", tokens[1]);
    expect(retried.submission?.id).toBe(original.submission?.id);
    expect((await getPilotStore().read()).vector!.tasks[0].submission!.job.attempts).toBe(0);
  });
});
