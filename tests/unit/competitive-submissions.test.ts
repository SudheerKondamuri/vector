/**
 * Artifact submission, evidence access and sponsor assessment against real PostgreSQL transactions and triggers, with
 * the chain replaced only at the RPC boundary (tests/support/stub-chain.ts).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";
import { chainTimes } from "../../lib/competitive/funding";
import { discoverTask, releaseSlot, reserveSlot } from "../../lib/competitive/marketplace";
import { inspectSubmission, readArtifact, sponsorAssessment, submitArtifacts, taskSubmissions } from "../../lib/competitive/submissions";
import { runCompetitiveJob } from "../../lib/competitive/jobs";
import { evaluatePure } from "../../lib/verification/engine";
import { canonicalJson, sha256 } from "../../lib/platform/canonical";
import { poolFor } from "../../lib/platform/database";
import { appoint, disposableSchema, fixtureWallet, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfile } from "../support/stub-chain";

const deliverables = [{ name: "report.md", format: "markdown" }, { name: "change.diff", format: "unified-diff" }];
const criteria = [{ id: "quality", method: "sponsor-review@1", deliverable: "report.md" },
  { id: "applies", method: "patch-applies@1", deliverable: "change.diff", config: { files: ["base.txt"] } }];
const inputs = [{ name: "base.txt", format: "text", content: "hello\n" }, { name: "notes.txt", format: "text", content: "Not used by any criterion.\n" }];
const report = "# Findings\nThe agreed analysis.\n";
const diff = "--- a/base.txt\n+++ b/base.txt\n@@ -1 +1 @@\n-hello\n+hello world\n";
const b64 = (value: string | Buffer) => Buffer.from(value).toString("base64");
const files = (overrides: Record<string, string> = {}) => [{ name: "report.md", base64: b64(overrides.report ?? report) }, { name: "change.diff", base64: b64(overrides.diff ?? diff) }];
const engine = { pure: async (input: Parameters<typeof evaluatePure>[0]) => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "none" }), profile: () => null };
/** Runs a function that may throw synchronously (input validation) or reject, as a promise. */
const attempt = <T>(run: () => Promise<T>) => Promise.resolve().then(run);

describe.skipIf(!testDatabaseUrl)("competitive submissions and evidence on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("sb-sponsor");
  const primary = person("sb-primary", true);
  const backup = person("sb-backup", true);
  const [a, b, c, d] = ["sb-operator-a", "sb-operator-b", "sb-operator-c", "sb-operator-d"].map(id => person(id));
  const reader = person("sb-reader");
  const outsider = person("sb-outsider");
  const link = (id: string) => pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [id, fixtureWallet(id)]);

  async function listed(options: Partial<SeedOptions> = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria, inputs, ...options });
    await mirrorEscrow(chain, pool, task);
    return { ...task, ...chainTimes(task.draft) };
  }
  const bundle = (task: { manifestHash: string }, artifacts: unknown = files()) => ({ manifestHash: task.manifestHash, artifacts });

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "submit"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, a, b, c, d, outsider]);
    await seedPeople([reader], ["tasks:read"]);
    for (const who of [a, b, c, d, outsider]) await link(who.id);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => chain.reset());

  describe("submitArtifacts", () => {
    it("validates the bundle against the committed deliverables before anything else", async () => {
      const task = await listed();
      const refuse = (value: unknown, status: number, who = a) => expect(attempt(() => submitArtifacts(task.id, who.session, value))).rejects.toMatchObject({ status });
      await refuse(bundle({ manifestHash: "0".repeat(64) }), 409);
      await refuse(bundle(task, files().slice(0, 1)), 400);
      await refuse(bundle(task, [files()[0], files()[0]]), 400);
      await refuse(bundle(task, [files()[0], { name: "other.diff", base64: b64(diff) }]), 400);
      await refuse(bundle(task, [files()[0], { name: "change.diff", base64: "aGVsbG8" }]), 400); // not canonical (unpadded) Base64
      await refuse(bundle(task, [files()[0], { name: "change.diff", base64: b64(Buffer.from([0xff, 0xfe, 0x41])) }]), 400); // not UTF-8
      await refuse(bundle(task, [files()[0], { name: "change.diff", base64: b64("diff\u0000with a NUL") }]), 400);
      await refuse(bundle(task, [files()[0], { name: "change.diff", base64: "" }]), 400);
      await refuse(bundle(task, [files()[0], { name: "change.diff", base64: b64(diff), format: "json" }]), 400);
      await refuse({ ...bundle(task), extra: true }, 400);
      await refuse(bundle(task, "not a list"), 400);
      await refuse(null, 400);
      await refuse(bundle(task, [files()[0], { name: "change.diff", base64: b64("x".repeat(1048577)) }]), 400); // over 1 MiB per file
      for (const who of [sponsor, primary, backup]) await refuse(bundle(task), 403, who);
      await expect(submitArtifacts(task.id, reader.credential, bundle(task))).rejects.toMatchObject({ status: 403 });
      await expect(submitArtifacts(randomUUID(), a.session, bundle(task))).rejects.toMatchObject({ status: 404 });
      // A valid bundle still needs an active slot.
      await expect(submitArtifacts(task.id, a.session, bundle(task))).rejects.toMatchObject({ status: 409, message: "Reserve an active submission slot first." });
      expect((await pool.query("SELECT FROM vector_competitive_submissions WHERE task_id = $1", [task.id])).rowCount).toBe(0);
    });

    it("limits a bundle to 4 MiB in total", async () => {
      const many = Array.from({ length: 5 }, (_, index) => ({ name: `part${index}.md`, format: "markdown" }));
      const task = await listed({ deliverables: many, criteria: [{ id: "quality", method: "sponsor-review@1", deliverable: "part0.md" }], inputs: [] });
      await reserveSlot(task.id, a.session, task.manifestHash);
      const large = b64("y".repeat(900 * 1024));
      await expect(submitArtifacts(task.id, a.session, bundle(task, many.map(item => ({ name: item.name, base64: large })))))
        .rejects.toMatchObject({ status: 413 });
      const fits = await submitArtifacts(task.id, a.session, bundle(task, many.map((item, index) => ({ name: item.name, base64: index < 4 ? large : b64("small") }))));
      expect(fits.created).toBe(true);
    });

    it("records an immutable bundle once, consuming the slot and queueing verification, and answers identical retries idempotently", async () => {
      const task = await listed();
      const { reservation } = await reserveSlot(task.id, a.session, task.manifestHash);
      // Artifacts may arrive in any order; the bundle hash covers the sorted descriptors.
      const first = await submitArtifacts(task.id, a.credential, bundle(task, [...files()].reverse()));
      const expectedHash = sha256(canonicalJson([
        { name: "change.diff", format: "unified-diff", sha256: sha256(Buffer.from(diff)) },
        { name: "report.md", format: "markdown", sha256: sha256(Buffer.from(report)) },
      ]));
      expect(first).toMatchObject({ created: true, submission: { taskId: task.id, operatorId: a.id, bundleHash: expectedHash, payoutAddress: fixtureWallet(a.id) } });
      const id = first.submission.id;
      expect((await pool.query("SELECT state FROM vector_competitive_reservations WHERE id = $1", [reservation.id])).rows).toEqual([{ state: "consumed" }]);
      expect((await pool.query("SELECT status FROM vector_competitive_jobs WHERE submission_id = $1", [id])).rows).toEqual([{ status: "queued" }]);
      expect((await pool.query(`SELECT name, format, digest FROM vector_competitive_artifacts WHERE submission_id = $1 ORDER BY name`, [id])).rows).toEqual([
        { name: "change.diff", format: "unified-diff", digest: sha256(Buffer.from(diff)) }, { name: "report.md", format: "markdown", digest: sha256(Buffer.from(report)) }]);

      expect(await submitArtifacts(task.id, a.session, bundle(task))).toMatchObject({ created: false, submission: { id } });
      await expect(submitArtifacts(task.id, a.session, bundle(task, files({ report: "# Other\nA different report.\n" }))))
        .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/different immutable/) });
      // The consumed slot can neither be released nor taken again, and it still counts against capacity.
      expect(await releaseSlot(task.id, a.session)).toEqual({ released: false });
      expect((await reserveSlot(task.id, a.session, task.manifestHash)).reservation).toMatchObject({ id: reservation.id, state: "consumed" });
      expect((await discoverTask(task.id, a.session)).task.availableSlots).toBe(task.draft.capacity - 1);
      expect((await discoverTask(task.id, a.session)).eligibility).toMatchObject({ canReserve: false, reason: "submitted" });
      await expect(pool.query("UPDATE vector_competitive_submissions SET bundle_hash = $2 WHERE id = $1", [id, "0".repeat(64)])).rejects.toThrow();
      await expect(pool.query("UPDATE vector_competitive_artifacts SET content = 'x' WHERE submission_id = $1", [id])).rejects.toThrow();
      await expect(pool.query("DELETE FROM vector_competitive_submissions WHERE id = $1", [id])).rejects.toThrow();

      // After the deadline the identical bundle is still acknowledged, but nothing new is accepted.
      await reserveSlot(task.id, b.session, task.manifestHash);
      chain.at(task.submissionEnd);
      expect(await submitArtifacts(task.id, a.session, bundle(task))).toMatchObject({ created: false, submission: { id } });
      await expect(submitArtifacts(task.id, b.session, bundle(task))).rejects.toMatchObject({ status: 409, message: "Competitive participation is closed." });
      chain.reset();
      chain.failing = true;
      await expect(submitArtifacts(task.id, b.session, bundle(task))).rejects.toMatchObject({ status: 503 });
      expect((await pool.query("SELECT operator_id FROM vector_competitive_submissions WHERE task_id = $1", [task.id])).rows).toEqual([{ operator_id: a.id }]);
    });

    it("refuses a released or lapsed reservation", async () => {
      const task = await listed();
      await reserveSlot(task.id, c.session, task.manifestHash);
      await releaseSlot(task.id, c.session);
      await expect(submitArtifacts(task.id, c.session, bundle(task))).rejects.toMatchObject({ status: 409, message: "Reserve an active submission slot first." });
      await pool.query(`INSERT INTO vector_competitive_reservations (id, task_id, operator_id, payout_address, expires_at)
        VALUES ($1, $2, $3, $4, clock_timestamp() + interval '1 second')`, [randomUUID(), task.id, d.id, fixtureWallet(d.id)]);
      await delay(1_200);
      await expect(submitArtifacts(task.id, d.session, bundle(task))).rejects.toMatchObject({ status: 409, message: "Reserve an active submission slot first." });
      expect((await pool.query("SELECT FROM vector_competitive_submissions WHERE task_id = $1", [task.id])).rowCount).toBe(0);
    });
  });

  describe("evidence and artifact access", () => {
    let task: Awaited<ReturnType<typeof listed>>;
    let mine: string;
    let theirs: string;

    beforeAll(async () => {
      task = await listed();
      await appoint(pool, task.id, primary.id);
      await reserveSlot(task.id, a.session, task.manifestHash);
      mine = (await submitArtifacts(task.id, a.session, bundle(task))).submission.id;
      theirs = (await seedSubmission(pool, task.id, c.id, [{ name: "report.md", format: "markdown", content: report }, { name: "change.diff", format: "unified-diff", content: diff }])).id;
      while (await runCompetitiveJob(database, { workerId: "submissions-test", engine })) { /* drain */ }
    });

    it("shows a submission and its evidence to its operator, the sponsor and an accepted reviewer only", async () => {
      const own = await inspectSubmission(mine, a.credential, false);
      expect(own).toMatchObject({ submission: { id: mine, operatorId: a.id }, manifestHash: task.manifestHash, job: { status: "complete" } });
      expect(own.artifacts).toEqual([
        { name: "change.diff", format: "unified-diff", sha256: sha256(Buffer.from(diff)), sizeBytes: Buffer.byteLength(diff) },
        { name: "report.md", format: "markdown", sha256: sha256(Buffer.from(report)), sizeBytes: Buffer.byteLength(report) }]);
      expect(own.receipts).toHaveLength(1);
      expect(own.receipts[0]).toMatchObject({ submissionId: mine, manifestHash: task.manifestHash });
      expect(own.verification!.currentEvidence).toBe(own.receipts[0].evidenceHash);
      expect(own).not.toHaveProperty("manifest");
      expect((await inspectSubmission(mine, a.session, true)).submission.id).toBe(mine);
      expect((await inspectSubmission(mine, sponsor.session, true)).submission.id).toBe(mine);
      expect((await inspectSubmission(theirs, primary.session, true)).submission.id).toBe(theirs);

      // Human-only visibility: the sponsor's credential, an unaccepted backup reviewer, another entrant and outsiders see nothing.
      for (const [token, human] of [[sponsor.credential, false], [backup.session, true], [c.session, true], [c.credential, false], [outsider.session, true]] as const) {
        await expect(inspectSubmission(mine, token, human)).rejects.toMatchObject({ status: 404 });
      }
      await expect(inspectSubmission(randomUUID(), a.session, true)).rejects.toMatchObject({ status: 404 });
      await expect(inspectSubmission(mine, reader.credential, false)).rejects.toMatchObject({ status: 403 });
    });

    it("bundles replay evidence with the artifacts, the committed manifest and only the inputs the criteria use", async () => {
      const replay = await inspectSubmission(mine, a.session, true, true);
      expect(replay.manifest).toMatchObject({ taskId: task.id, criteria: expect.any(Array) });
      expect(replay.artifacts.map(item => [item.name, Buffer.from(item.base64 as string, "base64").toString()]))
        .toEqual([["change.diff", diff], ["report.md", report]]);
      expect(replay.inputs).toEqual([{ name: "base.txt", format: "text", sha256: sha256(Buffer.from("hello\n")), base64: b64("hello\n") }]);
    });

    it("serves artifact bytes under the same rules and rejects unsafe names", async () => {
      const text = async (file: ReturnType<typeof readArtifact>) => Buffer.concat(await (await (await file).open()).toArray()).toString();
      expect(await text(readArtifact(mine, "change.diff", a.credential, false))).toBe(diff);
      expect(await text(readArtifact(mine, "report.md", sponsor.session, true))).toBe(report);
      await expect(readArtifact(mine, "missing.md", a.session, true)).rejects.toMatchObject({ status: 404 });
      await expect(readArtifact(mine, "report.md", outsider.session, true)).rejects.toMatchObject({ status: 404 });
      await expect(readArtifact(mine, "report.md", sponsor.credential, false)).rejects.toMatchObject({ status: 404 });
      for (const name of ["../report.md", ".hidden", "a/b"]) expect(() => readArtifact(mine, name, a.session, true)).toThrow(expect.objectContaining({ status: 404 }));
    });

    it("lists a task's submissions to the sponsor and accepted reviewers only", async () => {
      const listing = await taskSubmissions(task.id, sponsor.session);
      expect(listing.submissions.map(item => item.id).sort()).toEqual([mine, theirs].sort());
      expect(listing.criteria).toEqual(task.draft.criteria);
      expect((await taskSubmissions(task.id, primary.session)).submissions).toHaveLength(2);
      for (const who of [backup, a, outsider]) await expect(taskSubmissions(task.id, who.session)).rejects.toMatchObject({ status: 404 });
      await expect(taskSubmissions(task.id, sponsor.credential)).rejects.toMatchObject({ status: 401 });
      await expect(taskSubmissions(randomUUID(), sponsor.session)).rejects.toMatchObject({ status: 404 });
    });

    it("records one immutable, reasoned sponsor assessment per sponsor-reviewed criterion inside the review window", async () => {
      const reason = "The report covers the agreed analysis.";
      const assess = (value: unknown, who = sponsor) => attempt(() => sponsorAssessment(task.id, who.session, value));
      for (const value of [{ submissionId: mine, criterion: "quality", outcome: "passed", reason: "short" }, { submissionId: "x", criterion: "quality", outcome: "passed", reason },
        { submissionId: mine, criterion: "quality", outcome: "maybe", reason }, { submissionId: mine, criterion: "quality", outcome: "passed", reason, extra: 1 }]) {
        await expect(assess(value)).rejects.toMatchObject({ status: 400 });
      }
      await expect(assess({ submissionId: mine, criterion: "quality", outcome: "passed", reason }, primary)).rejects.toMatchObject({ status: 404 });
      await expect(assess({ submissionId: randomUUID(), criterion: "quality", outcome: "passed", reason })).rejects.toMatchObject({ status: 404 });
      await expect(assess({ submissionId: mine, criterion: "applies", outcome: "passed", reason })).rejects.toMatchObject({ status: 400 });
      chain.at(task.submissionEnd + task.reviewSeconds);
      await expect(assess({ submissionId: mine, criterion: "quality", outcome: "passed", reason })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/window has ended/) });
      chain.reset();
      expect(await assess({ submissionId: mine, criterion: "quality", outcome: "passed", reason: `  ${reason}  ` })).toEqual({ recorded: true });
      await expect(assess({ submissionId: mine, criterion: "quality", outcome: "failed", reason })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/immutable/) });
      expect((await pool.query("SELECT actor_id, outcome, reason FROM vector_competitive_assessments WHERE submission_id = $1", [mine])).rows)
        .toEqual([{ actor_id: sponsor.id, outcome: "passed", reason }]);
      expect((await inspectSubmission(mine, a.session, true)).assessments).toEqual([expect.objectContaining({ criterion: "quality", outcome: "passed", actorId: sponsor.id })]);
      // An escrow that is no longer confirmed as funded stops review.
      const other = await listed();
      const seeded = await seedSubmission(pool, other.id, d.id, [{ name: "report.md", format: "markdown", content: report }, { name: "change.diff", format: "unified-diff", content: diff }]);
      chain.escrows.clear();
      await expect(sponsorAssessment(other.id, sponsor.session, { submissionId: seeded.id, criterion: "quality", outcome: "passed", reason }))
        .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/remain confirmed/) });
    });
  });
});
