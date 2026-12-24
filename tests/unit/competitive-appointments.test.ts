/**
 * Reviewers accept or decline an agreement, the sponsor copies one that cannot open, and the people of an agreement can read it for as
 * long as it exists. On real PostgreSQL; only the RPC boundary is a stub.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { acceptAppointment, declineAppointment, readAppointment, reviewerAppointments } from "../../lib/competitive/appointments";
import { chainTimes } from "../../lib/competitive/funding";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { discoverTask, participationInput, planFunding, releaseSlot, reserveSlot } from "../../lib/competitive/marketplace";
import { listNotifications } from "../../lib/competitive/notifications";
import { abandonCommitment, addInput, copyTask, createDraft, getTask } from "../../lib/competitive/service";
import { submitArtifacts } from "../../lib/competitive/submissions";
import { taskMaterials } from "../../lib/work/materials";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, fixtureWallet, person, seedPeople, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfile } from "../support/stub-chain";

const deliverables = [{ name: "answer.json", format: "json" }];
const criteria = [{ id: "shape", method: "artifact-format@1", deliverable: "answer.json" }];

describe.skipIf(!testDatabaseUrl)("reviewers and the people of an agreement on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("appoint-sponsor");
  const primary = person("appoint-primary", true);
  const backup = person("appoint-backup", true);
  const ungranted = person("appoint-ungranted");
  const worker = person("appoint-worker");
  const idle = person("appoint-idle");
  const outsider = person("appoint-outsider");
  const link = (id: string) => pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, fixtureWallet(id)]);

  async function seeded(options: Partial<SeedOptions> = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria, ...options });
    if (!options.unfunded) await mirrorEscrow(chain, pool, task, 1);
    return { ...task, ...chainTimes(task.draft) };
  }
  const kinds = async (who: { session: string }, taskId: string) => (await listNotifications(who.session)).notifications.filter(item => item.taskId === taskId).map(item => item.kind).sort();

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "appointments"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, ungranted, worker, idle, outsider], ["tasks:read", "reservations:write", "submissions:read", "submissions:write"]);
    for (const who of [backup, worker, idle, outsider]) await link(who.id);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => chain.reset());

  it("asks only granted reviewers whom the agreement names, and accepts exactly the agreement they read", async () => {
    const task = await seeded({ unfunded: true });
    const other = await seeded({ unfunded: true, primary: ungranted.id });
    const { appointments } = await reviewerAppointments(primary.session);
    expect(appointments).toEqual([expect.objectContaining({ id: task.id, role: "primary", accepted: false, declined: false, manifestHash: task.manifestHash, title: task.draft.title,
      lifecycle: expect.objectContaining({ phase: "awaiting-funding" }) })]);
    expect((await reviewerAppointments(backup.session)).appointments.map(item => [item.id, item.role]).sort()).toEqual([[other.id, "backup"], [task.id, "backup"]].sort());
    // Being named is not enough without an active grant.
    expect(await reviewerAppointments(ungranted.session)).toEqual({ appointments: [] });
    await expect(readAppointment(other.id, ungranted.session)).rejects.toMatchObject({ status: 404 });
    for (const who of [outsider, sponsor]) {
      await expect(readAppointment(task.id, who.session)).rejects.toMatchObject({ status: 404 });
      await expect(acceptAppointment(task.id, who.session, task.manifestHash)).rejects.toMatchObject({ status: 404 });
      await expect(declineAppointment(task.id, who.session, undefined)).rejects.toMatchObject({ status: 404 });
    }

    expect(await readAppointment(task.id, primary.session)).toMatchObject({ role: "primary", answer: { state: "pending", at: null, reason: null }, sponsorName: sponsor.id, wallet: null,
      accept: { allowed: false, message: expect.stringMatching(/^Link a wallet/) }, manifestHash: task.manifestHash, manifest: { taskId: task.id, review: { primaryReviewerId: primary.id } } });
    await expect(acceptAppointment(task.id, primary.session, "f".repeat(64))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/exact committed agreement/) });
    await expect(acceptAppointment(task.id, primary.session, task.manifestHash)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/wallet/) });
    await link(primary.id);
    expect((await readAppointment(task.id, primary.session)).accept).toEqual({ allowed: true, message: null });
    const accepted = await acceptAppointment(task.id, primary.session, task.manifestHash);
    expect(accepted).toMatchObject({ answer: { state: "accepted" }, accept: { allowed: false } });
    // Again changes nothing, and the sponsor hears of it once.
    expect((await acceptAppointment(task.id, primary.session, task.manifestHash)).answer).toEqual(accepted.answer);
    expect(await kinds(sponsor, task.id)).toEqual(["appointment-accepted"]);
    expect((await reviewerAppointments(primary.session)).appointments[0]).toMatchObject({ accepted: true, declined: false });
    await expect(declineAppointment(task.id, primary.session, "Too late.")).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/cannot be withdrawn/) });
    await expect(pool.query("DELETE FROM vector_competitive_appointments WHERE task_id = $1", [task.id])).rejects.toThrow();
  });

  it("lets a reviewer decline with a reason, tells the sponsor, and accepts a change of mind", async () => {
    const task = await seeded({ unfunded: true });
    await acceptAppointment(task.id, primary.session, task.manifestHash);
    for (const reason of [7, "x".repeat(501), "a\0b"]) await expect(declineAppointment(task.id, backup.session, reason)).rejects.toMatchObject({ status: 400 });
    const declined = await declineAppointment(task.id, backup.session, "  I know one of the participants.  ");
    expect(declined).toMatchObject({ role: "backup", answer: { state: "declined", reason: "I know one of the participants." }, accept: { allowed: true } });
    // The first answer stays as it was given.
    expect((await declineAppointment(task.id, backup.session, "Something else.")).answer).toEqual(declined.answer);
    expect(await kinds(sponsor, task.id)).toEqual(["appointment-accepted", "appointment-declined"]);
    expect(await getTask(task.id, sponsor.session)).toMatchObject({ reviewerAcceptance: { primary: expect.any(String), backup: null },
      reviewerRefusals: { primary: null, backup: { at: declined.answer.at, reason: "I know one of the participants." } } });
    expect((await reviewerAppointments(backup.session)).appointments.find(item => item.id === task.id)).toMatchObject({ accepted: false, declined: true });
    await link(sponsor.id);
    await expect(planFunding(task.id, sponsor.session)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Both appointed reviewers must accept/) });

    await acceptAppointment(task.id, backup.session, task.manifestHash);
    expect(await getTask(task.id, sponsor.session)).toMatchObject({ reviewerAcceptance: { primary: expect.any(String), backup: expect.any(String) }, reviewerRefusals: { primary: null, backup: null } });
    await expect(pool.query("UPDATE vector_appointment_refusals SET reason = 'x' WHERE task_id = $1", [task.id])).rejects.toThrow();

    // Without a reason, and not after the time to submit.
    const other = await seeded({ unfunded: true });
    expect((await declineAppointment(other.id, primary.session, "  ")).answer).toMatchObject({ state: "declined", reason: null });
    const late = await seeded({ unfunded: true, deadline: new Date(Date.now() - 1000).toISOString() });
    expect((await readAppointment(late.id, primary.session)).accept).toEqual({ allowed: false, message: "The time to submit has ended, so this task cannot open any more." });
    await expect(acceptAppointment(late.id, primary.session, late.manifestHash)).rejects.toMatchObject({ status: 409 });
  });

  it("copies the terms and files of an agreement into a new draft, without what cannot be used again", async () => {
    const task = await seeded({ unfunded: true, inputs: [{ name: "data.json", format: "json", content: "[1,2]" }, { name: "expected.json", format: "json", content: "[2]", visibility: "hidden" }] });
    await declineAppointment(task.id, backup.session, undefined);
    const copy = await copyTask(task.id, sponsor.session);
    expect(copy).toMatchObject({ state: "draft", manifestHash: null, reviewerAcceptance: null, reviewerRefusals: null });
    const { backupReviewerId, ...kept } = task.draft;
    expect(backupReviewerId).toBe(backup.id);
    expect(copy.draft).toEqual(kept);
    expect(copy.inputs.map(({ name, sizeBytes, visibility }) => ({ name, sizeBytes, visibility }))).toEqual([{ name: "data.json", sizeBytes: 5, visibility: "public" }, { name: "expected.json", sizeBytes: 3, visibility: "hidden" }]);
    // The original is as it was, and the copy is a draft like any other.
    expect(await getTask(task.id, sponsor.session)).toMatchObject({ state: "committed", manifestHash: task.manifestHash, inputs: [{ name: "data.json" }, { name: "expected.json" }] });
    await addInput(copy.id, copy.revision, { name: "more.json", format: "json" }, Buffer.from("{}"), sponsor.session);
    expect((await getTask(copy.id, sponsor.session)).inputs).toHaveLength(3);

    // A deadline in the past and a reviewer without a grant are left out. A cancelled agreement can be copied too.
    const old = await seeded({ unfunded: true, primary: ungranted.id, deadline: new Date(Date.now() - 1000).toISOString() });
    await abandonCommitment(old.id, sponsor.session);
    const { draft } = await copyTask(old.id, sponsor.session);
    expect([draft.submissionDeadline, draft.primaryReviewerId, draft.backupReviewerId]).toEqual([undefined, undefined, backup.id]);

    await expect(copyTask(task.id, outsider.session)).rejects.toMatchObject({ status: 404 });
    await expect(copyTask(randomUUID(), sponsor.session)).rejects.toMatchObject({ status: 404 });
    await expect(copyTask((await createDraft({}, sponsor.session)).id, sponsor.session)).rejects.toMatchObject({ status: 409 });
  });

  describe("reading an agreement", () => {
    const work = { access: "participants", summary: "Two short files." };
    const inputs = [{ name: "data.json", format: "json", content: "[1,2,3]" }];

    it("shows the terms to its sponsor and reviewers before it is funded, and to nobody else", async () => {
      const task = await seeded({ unfunded: true, work, inputs });
      for (const [who, role] of [[sponsor, "sponsor"], [primary, "reviewer"]] as const) {
        const seen = await discoverTask(task.id, who.session, true);
        expect(seen).toMatchObject({ task: { id: task.id, status: "unfunded", manifestHash: task.manifestHash, materials: [{ name: "data.json" }] }, lifecycle: { phase: "awaiting-funding" }, reservation: null,
          eligibility: { role, canReserve: false, reason: role }, actions: { reserve: { allowed: false, reason: role } } });
        expect((await participationInput(task.id, who.session, undefined, true)).file.digest).toBe(task.manifestHash);
        // An agent credential of the same account is an outsider.
        await expect(discoverTask(task.id, who.credential)).rejects.toMatchObject({ status: 404 });
        await expect(participationInput(task.id, who.credential)).rejects.toMatchObject({ status: 404 });
      }
      for (const who of [outsider, worker]) await expect(discoverTask(task.id, who.session, true)).rejects.toMatchObject({ status: 404 });
      const other = await seeded({ unfunded: true, primary: ungranted.id });
      await expect(discoverTask(other.id, ungranted.session, true)).rejects.toMatchObject({ status: 404 });
    });

    it("keeps an agreement readable for its people when it has closed, also while the chain cannot be reached", async () => {
      const soon = new Date(Date.now() + 4000);
      soon.setMilliseconds(0);
      chain.at(BigInt(Math.floor(Date.now() / 1000)));
      const task = await seeded({ work, inputs, deadline: soon.toISOString() });
      await reserveSlot(task.id, idle.session, task.manifestHash);
      await reserveSlot(task.id, outsider.session, task.manifestHash);
      await releaseSlot(task.id, outsider.session);
      await reserveSlot(task.id, worker.credential, task.manifestHash);
      const { submission } = await submitArtifacts(task.id, worker.credential, { manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", base64: Buffer.from("{}").toString("base64") }] });
      expect(await discoverTask(task.id, idle.credential)).toMatchObject({ task: { status: "funded" }, lifecycle: { phase: "open" }, eligibility: { reason: "reserved" }, actions: { submit: { allowed: true }, release: { allowed: true } } });
      // Somebody who gave the place back reads what everybody can read: no names of materials that are only for participants.
      expect(await discoverTask(task.id, outsider.session, true)).toMatchObject({ task: { materials: null, feasibility: { count: 1 } }, eligibility: { canReserve: true } });

      await new Promise(resolve => setTimeout(resolve, soon.getTime() - Date.now() + 50));
      chain.failing = true;
      const seen = await discoverTask(task.id, worker.credential);
      expect(seen).toMatchObject({ task: { status: "funded", materials: [{ name: "data.json" }] }, lifecycle: { phase: "sponsor-review" }, reservation: { state: "consumed" },
        entry: { submissionId: submission.id, canRevise: false, reason: "closed", message: "The time to submit has ended." }, eligibility: { canReserve: false, reason: "submitted" },
        actions: { reserve: { allowed: false }, submit: { allowed: false, reason: "submitted" }, release: { allowed: false, reason: "submitted" } } });
      for (const who of [sponsor, primary, backup]) expect((await discoverTask(task.id, who.session, true)).task.materials).toHaveLength(1);
      // The agreement and its files follow the same rule.
      const { rows: [input] } = await pool.query("SELECT id FROM vector_competitive_inputs WHERE task_id = $1", [task.id]);
      for (const [token, human] of [[worker.credential, false], [sponsor.session, true], [primary.session, true]] as const) {
        expect((await participationInput(task.id, token, input.id, human)).file.content.toString()).toBe("[1,2,3]");
        expect(JSON.parse((await participationInput(task.id, token, undefined, human)).file.content.toString())).toMatchObject({ taskId: task.id });
        expect((await taskMaterials(task.id, token, human)).materials).toHaveLength(1);
      }
      chain.failing = false;
      await expect(discoverTask(task.id, outsider.session, true)).rejects.toMatchObject({ status: 404 });
      await expect(participationInput(task.id, outsider.session, undefined, true)).rejects.toMatchObject({ status: 404 });
      await expect(taskMaterials(task.id, outsider.session, true)).rejects.toMatchObject({ status: 404 });
    });
  });

  it("serves all of it over HTTP, to people and not to agent credentials", async () => {
    vi.stubEnv("VECTOR_APP_ORIGIN", "http://vector.test");
    const call = async (who: { session: string; credential: string }, method: string, path: string, body?: unknown, agent = false) => {
      const response = await handleCompetitiveRequest(new Request(`http://vector.test/api/marketplace/v2${path}`, { method,
        headers: { ...(agent ? { authorization: `Bearer ${who.credential}` } : { cookie: `vector_pilot_session=${who.session}`, origin: "http://vector.test" }), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }));
      return { status: response.status, body: await response.json() };
    };
    const task = await seeded({ unfunded: true });
    expect(await call(backup, "GET", `/appointments/${task.id}`)).toMatchObject({ status: 200, body: { answer: { state: "pending" }, manifestHash: task.manifestHash } });
    expect((await call(backup, "POST", `/appointments/${task.id}/decline`, { reason: "No time.", more: 1 })).status).toBe(400);
    expect(await call(backup, "POST", `/appointments/${task.id}/decline`, { reason: "No time." })).toMatchObject({ status: 200, body: { answer: { state: "declined", reason: "No time." } } });
    expect(await call(backup, "POST", `/appointments/${task.id}`, { manifestHash: task.manifestHash })).toMatchObject({ status: 200, body: { answer: { state: "accepted" } } });
    expect(await call(sponsor, "GET", `/discovery/${task.id}`)).toMatchObject({ status: 200, body: { task: { status: "unfunded" }, eligibility: { role: "sponsor" } } });
    expect(await call(sponsor, "GET", `/discovery/${task.id}/manifest`)).toMatchObject({ status: 200, body: { taskId: task.id } });
    expect(await call(sponsor, "POST", `/tasks/${task.id}/copy`, {})).toMatchObject({ status: 201, body: { task: { state: "draft", draft: { title: task.draft.title } } } });
    for (const [method, path, body] of [["GET", `/appointments/${task.id}`], ["POST", `/appointments/${task.id}/decline`, {}], ["POST", `/tasks/${task.id}/copy`, {}]] as const) {
      expect((await call(backup, method, path, body, true)).status).toBe(403);
    }
    expect((await call(backup, "GET", `/discovery/${task.id}`, undefined, true)).status).toBe(404);
  });
});
