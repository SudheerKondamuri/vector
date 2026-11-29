import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPilotStore } from "../../lib/pilot-server/store";
import { getReferenceBundle } from "../../lib/pilot-verifier/reference";
import { commitment, sha256 } from "../../lib/vector/canonical";
import { emptyVectorState, hexHash } from "../../lib/vector/model";
import { claimVectorJob, processVectorJob } from "../../lib/vector/jobs";
import { referenceMetadata, RUNNER_LIMITS, type VectorRunResult } from "../../lib/vector/runner";
import { validateEvidenceBundle } from "../../lib/vector/evidence";
import type { VectorTask } from "../../lib/vector/types";

const mocked = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../../lib/vector/runner.ts", async (importOriginal) => ({ ...await importOriginal<typeof import("../../lib/vector/runner.ts")>(), runVerification: mocked.run }));
let directory: string;
let fixture: VectorTask;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vector-jobs-unit-"));
  vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("VECTOR_STORAGE", "json"); vi.stubEnv("VECTOR_DATA_DIR", directory);
  mocked.run.mockReset();
  const now = new Date().toISOString(); const metadata = referenceMetadata("development-reference");
  const at = (hours: number) => new Date(Date.now() + (hours + 1) * 3600_000).toISOString();
  const manifest: VectorTask["manifest"] = { schemaVersion: 1, taskId: "worker-task", title: "Worker lifecycle fixture", description: "Controlled job persistence test", sponsor: { id: "sponsor", address: `0x${"1".repeat(40)}` }, agent: { id: "agent", address: `0x${"2".repeat(40)}` }, reviewers: { primary: { id: "primary", address: `0x${"3".repeat(40)}`, feeAtomic: "1" }, backup: { id: "backup", address: `0x${"4".repeat(40)}`, feeAtomic: "1" } }, acceptance: { minImprovementPct: 10, criteria: [{ id: "checks", description: "Committed checks" }] }, inputs: { sourceSha256: metadata.sourceSha256, baseCommit: metadata.baseCommit, sourcePath: metadata.sourcePath }, adapter: { id: metadata.id, sourceDigest: metadata.sourceDigest, dependencyDigest: metadata.dependencyDigest, imageDigest: metadata.imageDigest }, environment: { architecture: metadata.architecture, seed: 0, locale: "C", timezone: "UTC", compiler: metadata.compiler }, deadlines: { submission: at(0), verification: at(24), proposal: at(48), challenge: at(72), primary: at(120), backup: at(168) }, settlement: { chainId: 31337, contractAddress: `0x${"5".repeat(40)}`, tokenAddress: `0x${"6".repeat(40)}`, rewardAtomic: "10" }, limits: { ...RUNNER_LIMITS, patchBytes: 100000 }, retention: { days: 90, terms: "Fixture evidence retention" } };
  const patch = getReferenceBundle().patch;
  fixture = { id: "worker-task", ownerId: "sponsor", agentId: "agent", primaryReviewerId: "primary", backupReviewerId: "backup", title: manifest.title, description: manifest.description, status: "reserved", createdAt: now, updatedAt: now, manifest, manifestHash: hexHash(manifest), policyHash: hexHash({ policy: 1 }), taskHash: hexHash("worker-task"), criteriaRoot: hexHash("checks"), preflight: { status: "passed", attempts: 1 }, consents: [], challenges: [], reviews: [], transactions: [], submission: { id: "worker-submission", taskId: "worker-task", agentId: "agent", patch, artifactHash: sha256(patch), method: "External artifact", createdAt: now, runs: [], job: { status: "queued", attempts: 0, availableAt: now } } };
  await getPilotStore().mutate(state => { state.vector = emptyVectorState(); state.vector.tasks.push(fixture); });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(directory, { force: true, recursive: true }); });

function run(outcome: VectorRunResult["outcome"], reason: string = outcome): VectorRunResult {
  return { schemaVersion: 1, manifestHash: commitment(fixture.manifest), artifactHash: `sha256:${fixture.submission!.artifactHash}`, inputHash: `sha256:${fixture.manifest.inputs.sourceSha256}`, outcome, reason, checks: [{ id: "checks", name: "Worker fixture check", passed: outcome === "passed", detail: reason }], metrics: [], logs: [`Mock adapter outcome: ${reason}`], environment: { ...fixture.manifest.environment }, runner: { mode: "development-reference", identity: "job-test-adapter", isolation: "Mocked execution; lifecycle test only" }, resources: { elapsedMs: 1, outputBytes: 1, limits: RUNNER_LIMITS }, generatedAt: new Date().toISOString() };
}
async function stored() { return (await getPilotStore().read()).vector!.tasks[0]; }
async function retryReady() { await getPilotStore().mutate(state => { state.vector!.tasks[0].submission!.job.availableAt = new Date(Date.now() - 1).toISOString(); }); }

describe("durable bounded verification jobs", () => {
  it("atomically grants a queued job to only one concurrent worker", async () => {
    const claims = await Promise.all([claimVectorJob("worker-a"), claimVectorJob("worker-b")]);
    expect(claims.filter(Boolean)).toHaveLength(1); expect((await stored()).submission!.job.attempts).toBe(1);
    expect(mocked.run).not.toHaveBeenCalled();
  });
  it("retries one infrastructure error, preserves both records and freezes the final evidence root", async () => {
    mocked.run.mockResolvedValueOnce(run("inconclusive", "Infrastructure unavailable")).mockResolvedValueOnce(run("passed"));
    expect(await processVectorJob("worker-a")).toBe(true);
    let current = await stored(); expect(current.submission!.job.status).toBe("queued"); expect(current.submission!.evidenceRoot).toBeUndefined();
    expect(await processVectorJob("too-early")).toBe(false); await retryReady();
    expect(await processVectorJob("worker-b")).toBe(true); current = await stored();
    expect(current.submission!.job.attempts).toBe(2); expect(current.submission!.runs.map(result => result.outcome)).toEqual(["inconclusive", "passed"]);
    const root = current.submission!.evidenceRoot!; const verified = validateEvidenceBundle(current.submission!.bundle, root);
    expect(verified.result.outcome).toBe("passed"); expect(verified.bundle.files["review-history.json"]).toContain("Infrastructure unavailable");
    expect(await processVectorJob("worker-c")).toBe(false); expect((await stored()).submission!.evidenceRoot).toBe(root); expect(mocked.run).toHaveBeenCalledTimes(2);
  });
  it("does not retry an ordinary completed failing test", async () => {
    mocked.run.mockResolvedValue(run("failed", "Behavior mismatch"));
    await processVectorJob(); const current = await stored();
    expect(current.submission!.job.status).toBe("complete"); expect(current.submission!.job.attempts).toBe(1);
    expect(current.submission!.runs[0].outcome).toBe("failed"); expect(await processVectorJob()).toBe(false);
  });
  it("ends two inconclusive attempts with explicit inconclusive evidence and no third execution", async () => {
    mocked.run.mockResolvedValue(run("inconclusive", "Worker unavailable"));
    await processVectorJob(); await retryReady(); await processVectorJob();
    const current = await stored(); expect(current.submission!.job.status).toBe("complete"); expect(current.submission!.runs).toHaveLength(2);
    expect(validateEvidenceBundle(current.submission!.bundle, current.submission!.evidenceRoot!).result.outcome).toBe("inconclusive");
    expect(await processVectorJob()).toBe(false); expect(mocked.run).toHaveBeenCalledTimes(2);
  });
  it("recovers an expired first lease and records interruption before the only retry", async () => {
    await getPilotStore().mutate(state => { const job = state.vector!.tasks[0].submission!.job; job.status = "running"; job.attempts = 1; job.workerId = "dead-worker"; job.lockedAt = new Date(Date.now() - 121000).toISOString(); });
    const claim = await claimVectorJob("replacement");
    expect(claim?.attempt).toBe(2); const current = await stored();
    expect(current.submission!.runs).toHaveLength(1); expect(current.submission!.runs[0].outcome).toBe("inconclusive");
    expect(current.submission!.job.workerId).toBe("replacement");
  });
  it("finalizes an expired second lease with a correctly committed raw artifact hash", async () => {
    await getPilotStore().mutate(state => { const sub = state.vector!.tasks[0].submission!; sub.runs.push(run("inconclusive")); sub.job = { status: "running", attempts: 2, availableAt: new Date().toISOString(), workerId: "dead-worker", lockedAt: new Date(Date.now() - 121000).toISOString() }; });
    expect(await claimVectorJob("replacement")).toBeNull();
    const current = await stored(); expect(current.submission!.job.status).toBe("complete");
    const verified = validateEvidenceBundle(current.submission!.bundle, current.submission!.evidenceRoot!);
    expect(verified.result.artifactHash).toBe(`sha256:${sha256(current.submission!.patch)}`); expect(verified.result.outcome).toBe("inconclusive"); expect(mocked.run).not.toHaveBeenCalled();
  });
  it("ignores a late first-worker result after its expired lease was replaced and finalized", async () => {
    let completeOld!: (result: VectorRunResult) => void;
    mocked.run.mockImplementationOnce(() => new Promise<VectorRunResult>(resolve => { completeOld = resolve; })).mockResolvedValueOnce(run("passed", "Replacement result"));
    const oldJob = processVectorJob("old-worker");
    await vi.waitFor(() => expect(mocked.run).toHaveBeenCalledTimes(1));
    await getPilotStore().mutate(state => { state.vector!.tasks[0].submission!.job.lockedAt = new Date(Date.now() - 121000).toISOString(); });
    await processVectorJob("new-worker"); const root = (await stored()).submission!.evidenceRoot;
    completeOld(run("passed", "Stale first-worker result")); await oldJob;
    const current = await stored(); expect(current.submission!.evidenceRoot).toBe(root);
    expect(current.submission!.runs.map(result => result.reason)).not.toContain("Stale first-worker result");
    expect(current.submission!.runs.at(-1)!.reason).toBe("Replacement result");
  });
  it("exhausts an interrupted preflight after two claims without resetting the budget", async () => {
    await getPilotStore().mutate(state => { const current = state.vector!.tasks[0]; delete current.submission; current.preflight = { status: "running", attempts: 2, lockedAt: new Date(Date.now() - 121000).toISOString(), workerId: "dead-preflight" }; });
    expect(await claimVectorJob("replacement")).toBeNull(); const current = await stored();
    expect(current.preflight.status).toBe("inconclusive"); expect(current.preflight.runs).toHaveLength(1); expect(current.preflight.attempts).toBe(2);
  });
  it("finalizes unstarted verification at the committed deadline without launching a late run", async () => {
    mocked.run.mockResolvedValue(run("passed", "This run must not execute"));
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(fixture.manifest.deadlines.verification));
    expect(await processVectorJob("late-worker")).toBe(false);
    const current = await stored(); expect(current.submission!.job.status).toBe("complete");
    const result = validateEvidenceBundle(current.submission!.bundle, current.submission!.evidenceRoot!).result;
    expect(result.outcome).toBe("inconclusive"); expect(result.reason).toMatch(/deadline/i); expect(mocked.run).not.toHaveBeenCalled();
  });
  it("expires unstarted preflight at submission cutoff without executing", async () => {
    mocked.run.mockResolvedValue(run("passed", "This preflight must not execute"));
    await getPilotStore().mutate(state => { const current = state.vector!.tasks[0]; delete current.submission; current.preflight = { status: "queued", attempts: 0 }; });
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(fixture.manifest.deadlines.submission));
    expect(await processVectorJob("late-preflight")).toBe(false); expect((await stored()).preflight.status).toBe("inconclusive"); expect(mocked.run).not.toHaveBeenCalled();
  });
  it("cannot turn a run completing after the verification deadline into passing settlement evidence", async () => {
    let finish!: (result: VectorRunResult) => void;
    mocked.run.mockImplementationOnce(() => new Promise<VectorRunResult>(resolve => { finish = resolve; }));
    const working = processVectorJob("slow-worker"); await vi.waitFor(() => expect(mocked.run).toHaveBeenCalledOnce());
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(fixture.manifest.deadlines.verification)); finish(run("passed", "Late successful execution")); await working;
    const current = await stored(); expect(current.submission!.job.status).toBe("complete");
    const result = validateEvidenceBundle(current.submission!.bundle, current.submission!.evidenceRoot!).result;
    expect(result.outcome).toBe("inconclusive"); expect(result.reason).toMatch(/deadline/i);
  });
});
