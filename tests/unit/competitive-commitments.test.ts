/**
 * Milestones 1.2, 1.3, 1.5 and 1.6 against real PostgreSQL: a schema 3 agreement with hidden evaluation material,
 * participant access restrictions, receipt version 3 with a restricted record, replay by participant and sponsor,
 * an evaluator mismatch that leaves verification unresolved, sealed hidden bytes and schema 2 compatibility.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { chainTimes } from "../../lib/competitive/funding";
import { participationInput, reserveSlot } from "../../lib/competitive/marketplace";
import { inspectSubmission, submitArtifacts } from "../../lib/competitive/submissions";
import { runCompetitiveJob, type Engine } from "../../lib/competitive/jobs";
import { replayCompetitiveEvidence } from "../../lib/competitive/evaluation";
import { evaluatePure } from "../../lib/verification/engine";
import { committedEvaluator } from "../../lib/verification/evaluator";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, fixtureWallet, person, seedPeople, seedTask, testDatabaseUrl, type SeedOptions } from "../support/pg-fixture";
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

  it("keeps schema 2 agreements on receipt version 2 without new fields", async () => {
    const task = await listed({ schema: 2, inputs: inputs.map(({ visibility: _visibility, ...item }) => item) });
    const submission = await submitted(task, b, "[1,2,4]");
    expect(await verify()).toBe(true);
    const view = await inspectSubmission(submission, b.credential, false) as Record<string, any>;
    expect(view.receipts[0].version).toBe(2);
    expect(view.receipts[0]).not.toHaveProperty("evaluator");
    for (const result of view.receipts[0].results) expect(result).not.toHaveProperty("cause");
    expect(view.receipts[0].results.find((item: { criterion: string }) => item.criterion === "match").details.locations).toHaveLength(1);
  });
});
