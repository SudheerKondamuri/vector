import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";
import { claimJob, evaluateAttempt, loadContext, recordAttempt, runCompetitiveJob, type Engine } from "../../lib/competitive/jobs";
import { retryVerification } from "../../lib/competitive/verification";
import { sweepDeadlines } from "../../lib/competitive/deadlines";
import { evaluatePure } from "../../lib/verification/engine";
import { buildCommitment } from "../../lib/competitive/commitment";
import { poolFor } from "../../lib/pilot-server/store";
import { appoint, disposableSchema, person, seedPeople, seedSubmission, seedTask, testDatabaseUrl } from "../support/pg-fixture";

const schemaCriterion = { id: "shape", method: "json-schema@1", deliverable: "result.json",
  config: { schema: { type: "object", required: ["items"], properties: { items: { type: "array", minItems: 1 } } } } };
const humanCriterion = { id: "clarity", method: "sponsor-review@1", deliverable: "report.md" };
const files = [{ name: "result.json", format: "json", content: '{"items":[1,2]}' }, { name: "report.md", format: "markdown", content: "# Report\nDone." }];
const deliverables = [{ name: "result.json", format: "json" }, { name: "report.md", format: "markdown" }];

/** An engine whose pure stage fails with an infrastructure error for the first `failures` calls. */
function flakyEngine(failures: number, code = "verifier-crashed"): Engine & { calls: number } {
  const engine = {
    calls: 0,
    async pure(input: Parameters<typeof evaluatePure>[0]) {
      engine.calls++;
      if (engine.calls <= failures) throw Object.assign(new Error("Simulated evaluator crash."), { code });
      return evaluatePure(input);
    },
    sandbox: async () => ({ kind: "infrastructure" as const, code: "sandbox-unavailable", message: "No sandbox in this test." }),
    profile: () => null,
  };
  return engine;
}

describe.skipIf(!testDatabaseUrl)("durable verification lifecycle on PostgreSQL", () => {
  let pool: pg.Pool;
  let database: string;
  const operator = person("verify-operator");
  const outsider = person("verify-outsider");
  const sponsor = person("verify-sponsor");
  const primary = person("verify-primary", true);
  const backup = person("verify-backup", true);

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "verify"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    await seedPeople([operator, outsider, sponsor, primary, backup]);
  }, 30_000);

  afterAll(async () => {
    if (database) await poolFor(database).end();
    vi.unstubAllEnvs();
  });

  // Each test owns the queue: park jobs left runnable by earlier tests.
  beforeEach(async () => {
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_VERIFICATION_LEASE_SECONDS", "60");
    await pool.query("UPDATE vector_competitive_jobs SET available_at = 'infinity' WHERE status = 'queued'");
    await pool.query("UPDATE vector_competitive_jobs SET lease_until = 'infinity' WHERE status = 'running'");
  });

  const task = () => seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, deliverables, criteria: [schemaCriterion, humanCriterion] });
  const job = async (id: string) => (await pool.query("SELECT * FROM vector_competitive_jobs WHERE submission_id = $1", [id])).rows[0];
  const attempts = async (id: string) => (await pool.query("SELECT attempt, round, outcome, error_code, evidence_digest FROM vector_competitive_verification_attempts WHERE submission_id = $1 ORDER BY attempt", [id])).rows;
  const latestEvidence = async (id: string) => JSON.parse((await pool.query("SELECT content FROM vector_competitive_evidence WHERE submission_id = $1 ORDER BY attempt DESC LIMIT 1", [id])).rows[0].content.toString());
  const inbox = async (recipient: string, kind: string) => (await pool.query("SELECT subject, detail FROM vector_competitive_notifications WHERE recipient_id = $1 AND kind = $2", [recipient, kind])).rows;
  const drain = async (engine: Engine, worker = "test-worker") => { let count = 0; while (await runCompetitiveJob(database, { workerId: worker, engine })) count++; return count; };

  it("records a successful hybrid evaluation once, with reproducible evidence and a notification", async () => {
    const { id: taskId, manifestHash } = await task();
    const { id, bundleHash } = await seedSubmission(pool, taskId, operator.id, files);
    expect(await drain(flakyEngine(0))).toBe(1);
    expect(await job(id)).toMatchObject({ status: "complete", attempt: 1, round: 1, lease_id: null, last_error: null });
    expect(await attempts(id)).toMatchObject([{ attempt: 1, outcome: "evaluated", error_code: null }]);
    const receipt = await latestEvidence(id);
    expect(receipt).toMatchObject({ version: 2, status: "evaluated", manifestHash, bundleHash, attempt: 1, round: 1 });
    expect(receipt.results).toMatchObject([{ criterion: "shape", method: "json-schema@1", status: "passed" }, { criterion: "clarity", status: "pending-human-review" }]);
    expect(await inbox(operator.id, "verification-complete")).toHaveLength(1);
    expect(await inbox(sponsor.id, "verification-complete")).toHaveLength(1);
  });

  it("retries infrastructure errors with backoff, then marks the job unresolved without failing any criterion", async () => {
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "1500");
    const { id: taskId } = await task();
    const { id } = await seedSubmission(pool, taskId, operator.id, files);
    const engine = flakyEngine(99);
    expect(await runCompetitiveJob(database, { workerId: "w1", engine })).toBe(true);
    const first = await job(id);
    expect(first).toMatchObject({ status: "queued", round_attempts: 1, last_error: "verifier-crashed" });
    const wait = (first.available_at.getTime() - Date.now()) / 1000;
    expect(wait).toBeGreaterThan(1);
    expect(await runCompetitiveJob(database, { workerId: "w1", engine })).toBe(false);
    await pool.query("UPDATE vector_competitive_jobs SET available_at = clock_timestamp() WHERE submission_id = $1", [id]);
    await runCompetitiveJob(database, { workerId: "w1", engine });
    const second = await job(id);
    expect((second.available_at.getTime() - Date.now()) / 1000).toBeGreaterThan(5);
    await pool.query("UPDATE vector_competitive_jobs SET available_at = clock_timestamp() WHERE submission_id = $1", [id]);
    await runCompetitiveJob(database, { workerId: "w1", engine });
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    expect(await job(id)).toMatchObject({ status: "unresolved", round: 1, round_attempts: 3, last_error: "verifier-crashed", escalated_at: null });
    expect((await attempts(id)).map(item => item.outcome)).toEqual(["execution-error", "execution-error", "execution-error"]);
    const receipt = await latestEvidence(id);
    expect(receipt.status).toBe("execution-error");
    expect(receipt.results.map((item: { status: string }) => item.status)).toEqual(["execution-error", "pending-human-review"]);
    expect(JSON.stringify(receipt.results)).not.toContain('"failed"');
    expect(await inbox(operator.id, "verification-unresolved")).toHaveLength(1);
  });

  it("allows only authorized parties to retry, once per round, and escalates after the last round", async () => {
    const { id: taskId } = await task();
    await appoint(pool, taskId, primary.id);
    const { id } = await seedSubmission(pool, taskId, operator.id, files);
    const engine = flakyEngine(99, "sandbox-unavailable");
    await drain(engine);
    expect(await job(id)).toMatchObject({ status: "unresolved", round: 1 });
    const reason = "The worker host was repaired; evaluate again.";
    await expect(retryVerification(id, outsider.session, true, { reason })).rejects.toMatchObject({ status: 404 });
    await expect(retryVerification(id, sponsor.credential, false, { reason })).rejects.toMatchObject({ status: 404 });
    await expect(retryVerification(id, operator.session, true, { reason: "short" })).rejects.toMatchObject({ status: 400 });
    const [one, two] = await Promise.allSettled([retryVerification(id, operator.credential, false, { reason }), retryVerification(id, sponsor.session, true, { reason })]);
    expect([one.status, two.status].sort()).toEqual(["fulfilled", "rejected"]);
    expect(await job(id)).toMatchObject({ status: "queued", round: 2, round_attempts: 0 });
    await drain(engine);
    expect(await job(id)).toMatchObject({ status: "unresolved", round: 2, escalated_at: null });
    await expect(retryVerification(id, primary.session, true, { reason })).resolves.toMatchObject({ round: 3 });
    await drain(engine);
    const escalated = await job(id);
    expect(escalated).toMatchObject({ status: "unresolved", round: 3, attempt: 9 });
    expect(escalated.escalated_at).not.toBeNull();
    await expect(retryVerification(id, operator.session, true, { reason })).rejects.toMatchObject({ status: 409 });
    expect((await inbox(backup.id, "verification-escalated")).length).toBe(1);
    const { rows: retries } = await pool.query("SELECT round, actor_id FROM vector_competitive_retry_requests WHERE submission_id = $1 ORDER BY round", [id]);
    expect(retries.map(item => item.round)).toEqual([2, 3]);
    expect(retries[1].actor_id).toBe(primary.id);
  });

  it("refuses a retry of completed verification and after the resolution is frozen", async () => {
    const { id: taskId } = await task();
    const { id } = await seedSubmission(pool, taskId, operator.id, files);
    await drain(flakyEngine(0));
    const reason = "Please evaluate this submission again.";
    await expect(retryVerification(id, operator.session, true, { reason })).rejects.toMatchObject({ status: 409 });
    const frozen = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, deliverables, criteria: [schemaCriterion, humanCriterion] });
    const entry = await seedSubmission(pool, frozen.id, operator.id, files);
    await drain(flakyEngine(99));
    await pool.query("INSERT INTO vector_competitive_resolutions (task_id, content) VALUES ($1, $2)", [frozen.id, Buffer.from("{}")]);
    await expect(retryVerification(entry.id, operator.session, true, { reason })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("frozen") });
  });

  it("recovers a crashed worker's attempt as interrupted and ignores the stale worker's late result", async () => {
    vi.stubEnv("VECTOR_VERIFICATION_LEASE_SECONDS", "2");
    const { id: taskId } = await task();
    const { id } = await seedSubmission(pool, taskId, operator.id, files);
    const stale = await claimJob(pool, "crashed-worker");
    expect(stale).toMatchObject({ submissionId: id, attempt: 1 });
    expect(await runCompetitiveJob(database, { workerId: "healthy", engine: flakyEngine(0) })).toBe(false);
    await delay(2200);
    expect(await runCompetitiveJob(database, { workerId: "healthy", engine: flakyEngine(0) })).toBe(true);
    expect(await attempts(id)).toMatchObject([{ attempt: 1, outcome: "interrupted", error_code: "worker-interrupted" }, { attempt: 2, outcome: "evaluated" }]);
    const claim = stale as Exclude<typeof stale, null | "recovered">;
    const context = await loadContext(pool, id);
    expect(await recordAttempt(pool, claim, context, await evaluateAttempt(context, flakyEngine(0)))).toBe(false);
    expect((await attempts(id)).length).toBe(2);
    expect(await job(id)).toMatchObject({ status: "complete", attempt: 2 });
    vi.stubEnv("VECTOR_VERIFICATION_LEASE_SECONDS", "60");
  });

  it("marks a job unresolved when its workers keep disappearing", async () => {
    vi.stubEnv("VECTOR_VERIFICATION_LEASE_SECONDS", "2");
    const { id: taskId } = await task();
    const { id } = await seedSubmission(pool, taskId, operator.id, files);
    for (let index = 0; index < 3; index++) {
      expect(await claimJob(pool, `doomed-${index}`)).toMatchObject({ submissionId: id });
      await pool.query("UPDATE vector_competitive_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE submission_id = $1", [id]);
    }
    expect(await claimJob(pool, "observer")).toBe("recovered");
    expect(await job(id)).toMatchObject({ status: "unresolved", last_error: "worker-interrupted" });
    expect((await attempts(id)).map(item => item.outcome)).toEqual(["interrupted", "interrupted", "interrupted"]);
    vi.stubEnv("VECTOR_VERIFICATION_LEASE_SECONDS", "60");
  });

  it("processes each job exactly once when many workers claim concurrently", async () => {
    const { id: taskId } = await task();
    const ids: string[] = [];
    for (let index = 0; index < 4; index++) ids.push((await seedSubmission(pool, taskId, `concurrent-${index}`, files)).id);
    const other = await task();
    for (let index = 0; index < 4; index++) ids.push((await seedSubmission(pool, other.id, `concurrent-${index}`, files)).id);
    await Promise.all(Array.from({ length: 8 }, (_, index) => drain(flakyEngine(0), `parallel-${index}`)));
    for (const id of ids) {
      expect(await job(id)).toMatchObject({ status: "complete", attempt: 1 });
      expect(await attempts(id)).toHaveLength(1);
    }
  });

  it("keeps attempt history, retry requests and notification content immutable", async () => {
    const { id: taskId } = await task();
    const { id } = await seedSubmission(pool, taskId, operator.id, files);
    await drain(flakyEngine(0));
    await expect(pool.query("UPDATE vector_competitive_verification_attempts SET outcome = 'execution-error' WHERE submission_id = $1", [id])).rejects.toThrow(/cannot be changed/);
    await expect(pool.query("DELETE FROM vector_competitive_verification_attempts WHERE submission_id = $1", [id])).rejects.toThrow(/cannot be changed/);
    const { rows: [note] } = await pool.query("SELECT id FROM vector_competitive_notifications WHERE recipient_id = $1 AND detail->>'submissionId' = $2", [operator.id, id]);
    await expect(pool.query("UPDATE vector_competitive_notifications SET kind = 'dispute-opened' WHERE id = $1", [note.id])).rejects.toThrow(/marked read/);
    await pool.query("UPDATE vector_competitive_notifications SET read_at = clock_timestamp() WHERE id = $1", [note.id]);
    await expect(pool.query("UPDATE vector_competitive_notifications SET read_at = clock_timestamp() WHERE id = $1", [note.id])).rejects.toThrow(/marked read/);
  });

  it("gives every open task its turn, however many there are", async () => {
    const many = [];
    for (let index = 0; index < 3; index++) {
      const { id, draft } = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, deliverables, criteria: [humanCriterion] });
      await seedSubmission(pool, id, operator.id, files);
      many.push({ id, end: Date.parse(draft.submissionDeadline) / 1000 });
    }
    await sweepDeadlines(database, Math.max(...many.map(task => task.end)), 1);
    const { rows } = await pool.query("SELECT DISTINCT task_id FROM vector_competitive_notifications WHERE kind = 'sponsor-review-open' AND task_id = ANY($1)", [many.map(task => task.id)]);
    expect(rows).toHaveLength(3);
  });

  it("emits one escalation notification per committed stage boundary, however often the sweep runs", async () => {
    const { id: taskId, draft } = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, deliverables, criteria: [schemaCriterion, humanCriterion] });
    await seedSubmission(pool, taskId, operator.id, files);
    const end = Date.parse(draft.submissionDeadline) / 1000;
    const kinds = async () => (await pool.query("SELECT recipient_id, kind FROM vector_competitive_notifications WHERE task_id = $1 AND kind NOT LIKE 'verification-%' ORDER BY id", [taskId])).rows;
    await sweepDeadlines(database, end - 1);
    expect(await kinds()).toEqual([]);
    await sweepDeadlines(database, end);
    expect(await kinds()).toEqual([{ recipient_id: sponsor.id, kind: "sponsor-review-open" }]);
    await sweepDeadlines(database, end + 3600);
    await sweepDeadlines(database, end + 3600);
    const afterReview = await kinds();
    expect(afterReview).toContainEqual({ recipient_id: primary.id, kind: "sponsor-review-overdue" });
    expect(afterReview).toContainEqual({ recipient_id: operator.id, kind: "challenge-window-open" });
    expect(afterReview.filter(item => item.kind === "sponsor-review-overdue")).toHaveLength(2);
    await sweepDeadlines(database, end + 7200);
    await sweepDeadlines(database, end + 7200 + 86400);
    await sweepDeadlines(database, end + 7200 + 2 * 86400);
    const final = await kinds();
    expect(final).toContainEqual({ recipient_id: primary.id, kind: "review-window-open" });
    expect(final).toContainEqual({ recipient_id: backup.id, kind: "review-escalated-backup" });
    expect(final.filter(item => item.kind === "resolution-overdue").map(item => item.recipient_id).sort()).toEqual([backup.id, operator.id, primary.id, sponsor.id].sort());
    const count = final.length;
    await sweepDeadlines(database, end + 7200 + 3 * 86400);
    expect((await kinds()).length).toBe(count);
  });
});

describe.skipIf(!testDatabaseUrl)("migration 009 upgrades legacy verification rows in place", () => {
  it("turns an exhausted legacy job into an unresolved one and reconstructs its attempt history", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { pool, database } = await disposableSchema(testDatabaseUrl!, "legacy");
    try {
      // Rebuild the pre-009 shape: drop everything this suite applied and replay migrations 001-008 only.
      await pool.query("DROP SCHEMA " + (await pool.query("SELECT current_schema() AS s")).rows[0].s + " CASCADE");
      const name = new URL(database).searchParams.get("options")!.split("=")[1];
      await pool.query(`CREATE SCHEMA ${name}`);
      const migrations = (await readdir(join("db", "migrations"))).filter(file => /^\d+_.+\.sql$/.test(file)).sort();
      for (const file of migrations.filter(file => file < "009")) await pool.query(await readFile(join("db", "migrations", file), "utf8"));
      const { id: taskId } = await seedLegacyTask(pool);
      const { id } = await seedSubmission(pool, taskId, "legacy-operator", files);
      await pool.query("UPDATE vector_competitive_jobs SET status = 'error', attempt = 3 WHERE submission_id = $1", [id]);
      await pool.query("INSERT INTO vector_competitive_evidence (submission_id, attempt, content) VALUES ($1, 3, $2)", [id, Buffer.from(JSON.stringify({ status: "execution-error" }))]);
      for (const file of migrations.filter(file => file >= "009")) await pool.query(await readFile(join("db", "migrations", file), "utf8"));
      const { rows: [row] } = await pool.query("SELECT status, round, round_attempts, last_error, unresolved_at FROM vector_competitive_jobs WHERE submission_id = $1", [id]);
      expect(row).toMatchObject({ status: "unresolved", round: 1, round_attempts: 3, last_error: "legacy-exhausted" });
      expect(row.unresolved_at).not.toBeNull();
      const { rows: history } = await pool.query("SELECT attempt, outcome, error_code FROM vector_competitive_verification_attempts WHERE submission_id = $1", [id]);
      expect(history).toEqual([{ attempt: 3, outcome: "execution-error", error_code: "legacy-execution-error" }]);
    } finally { await poolFor(database).end(); }
  }, 30_000);
});

async function seedLegacyTask(pool: pg.Pool) {
  return seedTask(pool, { deliverables, criteria: [{ id: "shape", method: "artifact-format@1", deliverable: "result.json" }, humanCriterion] });
}

describe("receipt environment", () => {
  const encode = (name: string, format: string, text: string) => ({ name, format: format as "text", sha256: createHash("sha256").update(text).digest("hex"), base64: Buffer.from(text).toString("base64") });
  const input = {
    criteria: [{ id: "tests", method: "node-test@1", deliverable: "fix.diff", config: { files: ["lib.mjs", "lib.test.mjs"], tests: ["lib.test.mjs"], timeoutSeconds: 10 } }],
    artifacts: [encode("fix.diff", "unified-diff", "--- a/lib.mjs\n+++ b/lib.mjs\n@@ -1 +1 @@\n-export const add = (a, b) => a - b;\n+export const add = (a, b) => a + b;\n")],
    inputs: [encode("lib.mjs", "text", "export const add = (a, b) => a - b;\n"), encode("lib.test.mjs", "text", "import test from \"node:test\";\n")],
  };

  it("names the sandbox as a boundary when submitted code ran in it", async () => {
    const engine: Engine = {
      pure: async value => evaluatePure(value), profile: () => ({ runtime: "docker", image: `node@sha256:${"a".repeat(64)}` }),
      sandbox: async () => ({ kind: "result", logs: [], result: { status: "passed", summary: "All 1 committed test(s) passed in the isolated sandbox.", metric: 1 } }),
    };
    const profile = engine.profile()!;
    const commitment = buildCommitment(input.criteria, input.inputs.map(item => ({ name: item.name, sha256: item.sha256, sizeBytes: Buffer.from(item.base64, "base64").length })),
      profile, () => undefined, [{ name: "fix.diff", format: "unified-diff" }]);
    const outcome = await evaluateAttempt({ input, commitment } as never, engine);
    expect(outcome.status).toBe("evaluated");
    expect(outcome.environment).toMatchObject({ boundary: expect.stringContaining("docker sandbox"), sandbox: { runtime: "docker" } });
  });

  it("never runs node-test@1 for an agreement that committed no evaluator: its results were forgeable then", async () => {
    let ran = false;
    const engine: Engine = { pure: async value => evaluatePure(value), profile: () => ({ runtime: "docker", image: `node@sha256:${"a".repeat(64)}` }),
      sandbox: async () => { ran = true; return { kind: "result", logs: [], result: { status: "passed", summary: "passed", metric: 1 } }; } };
    const outcome = await evaluateAttempt({ input } as never, engine);
    expect(ran).toBe(false);
    expect(outcome.results).toMatchObject([{ criterion: "tests", status: "execution-error", code: "evaluator-quarantined", cause: "adapter-defect" }]);
  });
});
