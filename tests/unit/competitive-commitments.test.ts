/**
 * Milestones 1.2, 1.3, 1.5 and 1.6 against real PostgreSQL: a schema 3 agreement with hidden evaluation material,
 * participant access restrictions, receipt version 3 with a restricted record, replay by participant and sponsor,
 * an evaluator mismatch that leaves verification unresolved, sealed hidden bytes and schema 2 compatibility.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import type pg from "pg";
import { chainTimes } from "../../lib/competitive/funding";
import { participationInput, reserveSlot } from "../../lib/competitive/marketplace";
import { inspectSubmission, submitArtifacts } from "../../lib/competitive/submissions";
import { runCompetitiveJob, type Engine } from "../../lib/competitive/jobs";
import { replayCompetitiveEvidence } from "../../lib/competitive/evaluation";
import { hiddenCommitment } from "../../lib/competitive/commitment";
import { evaluatePure } from "../../lib/verification/engine";
import { committedEvaluator } from "../../lib/verification/evaluator";
import { poolFor } from "../../lib/platform/database";
import { appoint, disposableSchema, fixtureWallet, person, seedPeople, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfile } from "../support/stub-chain";

const deliverables = [{ name: "out.json", format: "json" }];
const criteria = [{ id: "shape", method: "json-schema@1", deliverable: "out.json", config: { schema: { type: "array" } } },
  { id: "match", method: "output-match@1", deliverable: "out.json", config: { expected: "expected.json" } }];
const inputs = [{ name: "expected.json", format: "json", content: "[1,2,3]", visibility: "hidden" as const }, { name: "brief.txt", format: "text", content: "Sort the numbers.\n" }];
const b64 = (value: string) => Buffer.from(value).toString("base64");
const engine: Engine = { pure: async input => evaluatePure(input), sandbox: async () => ({ kind: "infrastructure", code: "sandbox-unavailable", message: "none" }), profile: () => null };

describe.skipIf(!testDatabaseUrl)("schema 3 verification commitments on PostgreSQL", () => {
  const chain = new StubChain();
  let pool: pg.Pool;
  let database: string;
  const sponsor = person("vc-sponsor");
  const primary = person("vc-primary", true);
  const backup = person("vc-backup", true);
  const [a, b] = ["vc-operator-a", "vc-operator-b"].map(id => person(id));

  async function listed(options: Partial<SeedOptions> = {}) {
    const task = await seedTask(pool, { owner: sponsor.id, primary: primary.id, backup: backup.id, profile: stubProfile, deliverables, criteria, inputs, schema: 3, ...options });
    await mirrorEscrow(chain, pool, task);
    return { ...task, ...chainTimes(task.draft) };
  }
  async function submitted(task: { id: string; manifestHash: string }, who: typeof a, artifact: string) {
    await reserveSlot(task.id, who.session, task.manifestHash);
    return (await submitArtifacts(task.id, who.session, { manifestHash: task.manifestHash, artifacts: [{ name: "out.json", base64: b64(artifact) }] })).submission.id as string;
  }
  const verify = (with_: Engine = engine) => runCompetitiveJob(database, { workerId: "vc-worker", engine: with_ });

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "commit"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_VERIFICATION_RETRY_BASE_MS", "0");
    vi.stubEnv("VECTOR_COMPETITIVE_RPC_URL", await chain.start());
    await seedPeople([sponsor, primary, backup, a, b]);
    for (const who of [a, b]) await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [who.id, fixtureWallet(who.id)]);
  }, 30_000);
  afterAll(async () => { vi.unstubAllEnvs(); await chain.stop(); if (database) await poolFor(database).end(); });
  beforeEach(() => chain.reset());

  it("commits the evaluator and hidden material, and never serves hidden bytes to a participant", async () => {
    const task = await listed();
    const { rows: [row] } = await pool.query<{ content: Buffer }>("SELECT content FROM vector_competitive_manifests WHERE task_id = $1", [task.id]);
    const manifest = JSON.parse(row.content.toString("utf8"));
    expect(manifest).toMatchObject({ schemaVersion: 3, verification: { evaluator: committedEvaluator(), dependencyPolicy: { id: "committed-files-only@1" },
      hiddenMaterials: [{ name: "expected.json", sizeBytes: 7 }] } });
    const hidden = manifest.inputs.find((item: { name: string }) => item.name === "expected.json");
    const brief = manifest.inputs.find((item: { name: string }) => item.name === "brief.txt");
    expect(hidden.visibility).toBe("hidden");
    await reserveSlot(task.id, a.session, task.manifestHash);
    expect((await participationInput(task.id, a.session, brief.id)).file.content.toString()).toBe("Sort the numbers.\n");
    await expect(participationInput(task.id, a.session, hidden.id)).rejects.toMatchObject({ status: 404 });
  });

  it("seals hidden results in the receipt, keeps full diagnostics restricted, and lets each role replay what it may hold", async () => {
    const task = await listed();
    const submission = await submitted(task, a, "[1,2,4]");
    expect(await verify()).toBe(true);

    const own = await inspectSubmission(submission, a.credential, false, true) as Record<string, any>;
    const receipt = own.receipts[0];
    expect(receipt).toMatchObject({ version: 3, status: "evaluated", evaluator: committedEvaluator(), restricted: { criteria: ["match"] } });
    expect(receipt.results.find((item: { criterion: string }) => item.criterion === "match")).toMatchObject({ status: "failed", cause: "participant-invalid", details: { mismatches: 1 } });
    expect(JSON.stringify(own)).not.toContain("locations");
    expect(own.inputs).toEqual([]);
    expect(own.withheldInputs).toEqual(["expected.json"]);
    expect(own.restricted).toBeUndefined();
    await expect(replayCompetitiveEvidence(JSON.parse(JSON.stringify(own)), own.verification.currentEvidence))
      .resolves.toMatchObject({ reproduced: ["shape"], notReplayed: ["match"], withheld: ["expected.json"] });

    const sponsorView = await inspectSubmission(submission, sponsor.session, true, true) as Record<string, any>;
    expect(sponsorView.inputs.map((item: { name: string }) => item.name)).toEqual(["expected.json"]);
    expect(sponsorView.restricted[0]).toMatchObject({ attempt: 1, digest: receipt.restricted.digest, results: [{ criterion: "match", details: { locations: [{ path: "[2]" }] } }] });
    await expect(replayCompetitiveEvidence(JSON.parse(JSON.stringify(sponsorView)), sponsorView.verification.currentEvidence))
      .resolves.toMatchObject({ reproduced: ["shape", "match"], notReplayed: [], restrictedVerified: true });
  });

  it("leaves verification unresolved, not failed, when the worker's evaluator differs from the committed one", async () => {
    const task = await listed();
    const submission = await submitted(task, b, "[1,2,3]");
    const drifted: Engine = { ...engine, evaluator: () => ({ ...committedEvaluator(), version: "9.9.9", digest: "0".repeat(64) }) };
    for (let attempt = 0; attempt < 3; attempt++) expect(await verify(drifted)).toBe(true);
    const { rows: [job] } = await pool.query("SELECT status, last_error FROM vector_competitive_jobs WHERE submission_id = $1", [submission]);
    expect(job.status).toBe("unresolved");
    const view = await inspectSubmission(submission, b.credential, false) as Record<string, any>;
    for (const receipt of view.receipts) {
      expect(receipt.status).toBe("execution-error");
      for (const result of receipt.results) expect(result).toMatchObject({ status: "execution-error", code: "evaluator-mismatch", cause: "environment-defect" });
    }
  });

  it("keeps committed hidden bytes immutable", async () => {
    const task = await listed();
    for (const sql of ["UPDATE vector_competitive_inputs SET content = convert_to('[9]', 'UTF8') WHERE task_id = $1 AND name = 'expected.json'",
      "UPDATE vector_competitive_inputs SET visibility = 'public' WHERE task_id = $1",
      "DELETE FROM vector_competitive_inputs WHERE task_id = $1"]) {
      await expect(pool.query(sql, [task.id])).rejects.toThrow();
    }
  });

  describe("schema 4 salted hidden commitments", () => {
    const guessable = "[1,2,3]";
    const plainDigest = createHash("sha256").update(guessable).digest("hex");

    it("publishes no plain digest or size of hidden material anywhere a participant can read", async () => {
      const task = await listed({ schema: 4 });
      const { rows: [row] } = await pool.query<{ content: Buffer }>("SELECT content FROM vector_competitive_manifests WHERE task_id = $1", [task.id]);
      const manifest = JSON.parse(row.content.toString("utf8"));
      const hidden = manifest.inputs.find((item: { name: string }) => item.name === "expected.json");
      expect(manifest.schemaVersion).toBe(4);
      expect(Object.keys(hidden).sort()).toEqual(["commitment", "format", "id", "name", "visibility"]);
      expect(manifest.verification).toMatchObject({ hiddenScheme: "hmac-sha256-salted@1", hiddenMaterials: [{ name: "expected.json", commitment: hidden.commitment }] });
      expect(Object.keys(manifest.verification.hiddenMaterials[0]).sort()).toEqual(["commitment", "name"]);
      // The commitment is not the plain hash, and a guess cannot be checked against it without the salt.
      expect(row.content.toString("utf8")).not.toContain(plainDigest);
      expect(hidden.commitment).not.toBe(plainDigest);
      const { rows: [salt] } = await pool.query<{ salt: Buffer }>("SELECT salt FROM vector_competitive_hidden_salts WHERE input_id = $1", [hidden.id]);
      expect(salt.salt).toHaveLength(32);
      expect(hiddenCommitment(salt.salt, Buffer.from(guessable))).toBe(hidden.commitment);

      const submission = await submitted(task, a, "[1,2,4]");
      expect(await verify()).toBe(true);
      const own = await inspectSubmission(submission, a.credential, false, true) as Record<string, any>;
      const text = JSON.stringify(own);
      expect(text).not.toContain(plainDigest);
      expect(text).not.toContain(salt.salt.toString("hex"));
      expect(own.hiddenSalts).toBeUndefined();
      expect(own.receipts[0].inputs).toEqual([{ name: "expected.json", commitment: hidden.commitment }]);
      await expect(replayCompetitiveEvidence(JSON.parse(text), own.verification.currentEvidence))
        .resolves.toMatchObject({ reproduced: ["shape"], notReplayed: ["match"], withheld: ["expected.json"] });
    });

    it("lets the sponsor and reviewers open the commitment and replay, and refuses a wrong salt", async () => {
      const task = await listed({ schema: 4 });
      await appoint(pool, task.id, primary.id);
      const submission = await submitted(task, b, "[1,2,3]");
      expect(await verify()).toBe(true);
      for (const who of [sponsor, primary]) {
        const view = await inspectSubmission(submission, who.session, true, true) as Record<string, any>;
        expect(view.hiddenSalts).toEqual([{ name: "expected.json", salt: expect.stringMatching(/^[a-f0-9]{64}$/) }]);
        await expect(replayCompetitiveEvidence(JSON.parse(JSON.stringify(view)), view.verification.currentEvidence))
          .resolves.toMatchObject({ reproduced: ["shape", "match"], notReplayed: [] });
        const forged = { ...view, hiddenSalts: [{ name: "expected.json", salt: "0".repeat(64) }] };
        await expect(replayCompetitiveEvidence(JSON.parse(JSON.stringify(forged)), view.verification.currentEvidence)).rejects.toThrow(/missing or altered/);
      }
    });

    it("keeps salts immutable and refuses evaluation when the hidden bytes do not open the commitment", async () => {
      const task = await listed({ schema: 4 });
      const { rows: [hidden] } = await pool.query<{ id: string }>("SELECT id FROM vector_competitive_inputs WHERE task_id = $1 AND name = 'expected.json'", [task.id]);
      for (const sql of ["UPDATE vector_competitive_hidden_salts SET salt = $2 WHERE input_id = $1", "DELETE FROM vector_competitive_hidden_salts WHERE input_id = $1 AND $2::bytea IS NOT NULL"]) {
        await expect(pool.query(sql, [hidden.id, randomBytes(32)])).rejects.toThrow();
      }
      await expect(pool.query("INSERT INTO vector_competitive_hidden_salts (input_id, salt) VALUES ($1, $2)", [hidden.id, randomBytes(32)])).rejects.toThrow();
      const { rows: [brief] } = await pool.query<{ id: string }>("SELECT id FROM vector_competitive_inputs WHERE task_id = $1 AND name = 'brief.txt'", [task.id]);
      await expect(pool.query("INSERT INTO vector_competitive_hidden_salts (input_id, salt) VALUES ($1, $2)", [brief.id, randomBytes(32)])).rejects.toThrow(/hidden input/);

      // Simulate tampered storage (bypassing the immutability trigger) to prove the worker checks the commitment itself.
      const submission = await submitted(task, a, "[1,2,3]");
      const client = await pool.connect();
      try {
        await client.query("SET session_replication_role = replica");
        await client.query("UPDATE vector_competitive_inputs SET content = convert_to('[1,2,4]', 'UTF8') WHERE id = $1", [hidden.id]);
      } finally { await client.query("SET session_replication_role = origin"); client.release(); }
      for (let attempt = 0; attempt < 3; attempt++) await verify();
      const { rows: [job] } = await pool.query("SELECT status, last_error FROM vector_competitive_jobs WHERE submission_id = $1", [submission]);
      expect(job).toMatchObject({ status: "unresolved", last_error: "input-integrity" });
    });
  });

  it("runs an agreement sealed before an evaluator upgrade only where the code is unchanged, without touching the agreement", async () => {
    const release120 = { id: committedEvaluator().id, version: "1.2.0", digest: "452d26f46c7e96dd24b67eb4887bd160c035da7c174ee8092081aca18b12f527" };
    const exact = await listed({ evaluator: release120 });
    const tolerant = await listed({ evaluator: release120, criteria: [criteria[0],
      { id: "match", method: "output-match@1", deliverable: "out.json", config: { expected: "expected.json", ignoreOrder: true, absoluteTolerance: 1 } }] });
    const manifestBytes = async (id: string) => (await pool.query<{ content: Buffer; digest: string }>("SELECT content, digest FROM vector_competitive_manifests WHERE task_id = $1", [id])).rows[0];
    const before = await Promise.all([exact.id, tolerant.id].map(manifestBytes));
    const exactSubmission = await submitted(exact, a, "[1,2,3]");
    const tolerantSubmission = await submitted(tolerant, b, "[3,1,2]");
    expect(await verify()).toBe(true);
    expect(await verify()).toBe(true);

    // Unchanged code for this configuration: evaluated, with both evaluators named in the receipt.
    const passed = await inspectSubmission(exactSubmission, a.credential, false) as Record<string, any>;
    expect(passed.verification.status).toBe("complete");
    expect(passed.receipts[0]).toMatchObject({ status: "evaluated", evaluator: { version: "1.2.0" }, environment: { compatibility: {
      lineage: "vector-evaluator-lineage@1", committed: { version: "1.2.0" }, executed: { digest: committedEvaluator().digest },
      criteria: { shape: { status: "compatible" }, match: { status: "compatible" } } } } });
    expect(passed.receipts[0].results.map((item: { status: string }) => item.status)).toEqual(["passed", "passed"]);

    // The 1.2.0 tolerance pairing was defective: quarantined at once, never re-judged by 1.3.0, never the participant's fault.
    const quarantined = await inspectSubmission(tolerantSubmission, b.credential, false) as Record<string, any>;
    expect(quarantined.verification.status).toBe("unresolved");
    expect(quarantined.receipts).toHaveLength(1);
    expect(quarantined.receipts[0].results.find((item: { criterion: string }) => item.criterion === "match"))
      .toMatchObject({ status: "execution-error", code: "evaluator-quarantined", cause: "adapter-defect" });
    expect(quarantined.receipts[0].results.find((item: { criterion: string }) => item.criterion === "shape")).toMatchObject({ status: "passed" });

    // The agreements themselves are byte-for-byte unchanged.
    expect(await Promise.all([exact.id, tolerant.id].map(manifestBytes))).toEqual(before);
  });

  it("keeps schema 2 agreements on receipt version 2 without new fields", async () => {
    const task = await listed({ schema: 2, inputs: inputs.map(({ visibility: _visibility, ...item }) => item) });
    const submission = await submitted(task, b, "[1,2,4]");
    expect(await verify()).toBe(true);
    const view = await inspectSubmission(submission, b.credential, false) as Record<string, any>;
    expect(view.receipts[0].version).toBe(2);
    expect(view.receipts[0]).not.toHaveProperty("evaluator");
    for (const result of view.receipts[0].results) expect(result).not.toHaveProperty("cause");
    // output-match@1 did not exist before manifest schema 3: the lineage quarantines it rather than judging it.
    expect(view.receipts[0].results.find((item: { criterion: string }) => item.criterion === "match")).toMatchObject({ status: "execution-error", code: "evaluator-quarantined" });
    expect(view.receipts[0].results.find((item: { criterion: string }) => item.criterion === "shape")).toMatchObject({ status: "passed" });
  });
});
