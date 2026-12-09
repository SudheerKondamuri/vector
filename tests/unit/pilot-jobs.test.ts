import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { handleHistoricalFixture as handlePilotRequest } from "../support/legacy-pilot";
import { createPilotStore } from "../../lib/pilot-server/store";
import { claimVerificationJob, completeVerificationJob, failVerificationJob, workerEvidence } from "../../lib/pilot-server/jobs";
import type { PilotSubmission, PilotTask } from "../../lib/pilot-types";

// The legacy pilot verification queue consumed by worker/index.ts. Historical submissions are built with the legacy test
// fixture, which queues one verification job per submission.
process.env.VECTOR_LEGACY_WRITES = "enabled";
const origin = "http://localhost:3000";
const patch = "diff --git a/src/Target.sol b/src/Target.sol\n--- a/src/Target.sol\n+++ b/src/Target.sol\n@@ -1 +1 @@\n-contract Target {}\n+contract Target { uint256 value; }\n";
let directory: string;

async function request(path: string, method = "GET", body?: unknown, cookie?: string) {
  return handlePilotRequest(new Request(`${origin}/api/pilot${path}`, {
    method, headers: { ...(method !== "GET" ? { origin, "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }));
}

async function submitted(): Promise<{ task: PilotTask; submission: PilotSubmission }> {
  const registered = await request("/auth/register", "POST", { email: "owner@example.com", name: "Owner", password: "a secure test password" });
  const cookie = registered.headers.get("set-cookie")!.split(";")[0];
  const created = await request("/tasks", "POST", {
    title: "Optimize a bounded target", description: "Reduce the measured cost while preserving behavior.", fixture: "external",
    repoUrl: "https://example.com/owner/repository", baseCommit: "a".repeat(40), target: "Target.run", scopePaths: ["src/Target.sol"],
    constraints: "Preserve behavior and ABI.", minImprovementPct: 10, deadline: new Date(Date.now() + 86_400_000).toISOString(), maxSubmissions: 5,
    priceUsd: 100, operatorRewardUsd: 60, paymentTerms: "Recorded separately.", reviewTerms: "Measured improvement.", inviteEmails: [],
  }, cookie);
  const task = (await created.json()).task as PilotTask;
  expect((await request(`/tasks/${task.id}/publish`, "POST", {}, cookie)).status).toBe(200);
  const response = await request(`/tasks/${task.id}/submissions`, "POST", { patch, baseCommit: task.baseCommit, method: "Measured optimization", computeUsd: 1, effortMinutes: 15 }, cookie);
  expect(response.status).toBe(201);
  return { task, submission: (await response.json()).submission as PilotSubmission };
}

/** The submission's queued job, made available now (with optional changes). */
async function queue(submissionId: string, overrides: Record<string, unknown> = {}) {
  let id = "";
  await createPilotStore(directory).mutate(state => {
    const job = state.jobs.find(candidate => candidate.submissionId === submissionId)!;
    Object.assign(job, { availableAt: new Date(Date.now() - 1000).toISOString(), ...overrides });
    id = job.id;
  });
  return id;
}

const evidence = (artifactHash: string, passed = true) => workerEvidence({ artifactHash, engine: "external-verifier", environment: "test",
  checks: [{ name: "Correctness", passed, detail: passed ? "pass" : "fail" }], metrics: [], logs: [], limitations: [], replayCommand: "replay", elapsedMs: 5 });
const state = () => createPilotStore(directory).read();

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vector-pilot-jobs-"));
  process.env.VECTOR_DATA_DIR = directory;
});
afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.VECTOR_DATA_DIR;
  await rm(directory, { recursive: true, force: true });
});

describe("legacy verification queue", () => {
  it("leases a queued job once and records bound evidence only from the leasing worker", async () => {
    const { task, submission } = await submitted();
    const jobId = await queue(submission.id);
    await expect(claimVerificationJob("")).rejects.toMatchObject({ status: 400 });
    await expect(claimVerificationJob("w".repeat(81))).rejects.toMatchObject({ status: 400 });
    const claimed = await claimVerificationJob("worker-a");
    expect(claimed).toMatchObject({ job: { id: jobId, status: "running", attempts: 1, lockedBy: "worker-a" }, task: { id: task.id }, submission: { id: submission.id } });
    expect(await claimVerificationJob("worker-b")).toBeNull();
    await expect(completeVerificationJob(jobId, "worker-b", evidence(submission.artifactHash))).rejects.toMatchObject({ status: 409 });
    await expect(completeVerificationJob(jobId, "worker-a", evidence("f".repeat(64)))).rejects.toMatchObject({ status: 400 });
    await expect(completeVerificationJob(jobId, "worker-a", { ...evidence(submission.artifactHash), source: "reference-run" })).rejects.toMatchObject({ status: 400 });
    const verified = await completeVerificationJob(jobId, "worker-a", evidence(submission.artifactHash));
    expect(verified).toMatchObject({ status: "verified", evidence: { outcome: "passed", source: "worker-run" } });
    const after = await state();
    expect(after.jobs[0]).toMatchObject({ status: "succeeded" });
    expect(after.jobs[0].lockedBy).toBeUndefined();
    expect(after.events.at(-1)).toMatchObject({ type: "submission.verified", actorName: "worker:worker-a" });
    // Evidence is recorded once: the job is finished and the submission is no longer eligible.
    await expect(completeVerificationJob(jobId, "worker-a", evidence(submission.artifactHash))).rejects.toMatchObject({ status: 409 });
  });

  it("records failing evidence as a failed submission", async () => {
    const { submission } = await submitted();
    const jobId = await queue(submission.id);
    await claimVerificationJob("worker-a");
    expect(await completeVerificationJob(jobId, "worker-a", evidence(submission.artifactHash, false))).toMatchObject({ status: "failed", evidence: { outcome: "failed" } });
    expect((await state()).jobs[0]).toMatchObject({ status: "failed", errorMessage: "Verification checks failed." });
  });

  it("backs off retryable failures, retries within the attempt limit and then stops", async () => {
    const { submission } = await submitted();
    const jobId = await queue(submission.id, { maxAttempts: 2 });
    await claimVerificationJob("worker-a");
    await expect(failVerificationJob(jobId, "worker-b", "not mine")).rejects.toMatchObject({ status: 409 });
    const start = Date.now();
    await failVerificationJob(jobId, "worker-a", `sandbox unavailable ${"x".repeat(5000)}`);
    let job = (await state()).jobs[0];
    expect(job).toMatchObject({ status: "failed" });
    expect(job.lockedBy).toBeUndefined();
    expect(job.errorMessage).toHaveLength(4000);
    // The audit event is bounded too: an over-long event once made the store refuse to save the failure.
    expect((await state()).events.at(-1)!.message.length).toBeLessThanOrEqual(4000);
    expect(Date.parse(job.availableAt) - start).toBeGreaterThanOrEqual(59_000);
    expect((await state()).events.at(-1)).toMatchObject({ type: "submission.verification-failed" });
    // Not claimable until its back-off ends.
    expect(await claimVerificationJob("worker-a")).toBeNull();
    vi.spyOn(Date, "now").mockReturnValue(start + 61_000);
    expect(await claimVerificationJob("worker-a")).toMatchObject({ job: { id: jobId, attempts: 2 } });
    await failVerificationJob(jobId, "worker-a", "still unavailable");
    job = (await state()).jobs[0];
    // The attempt limit is reached: no back-off, and the job is not offered again.
    expect(Date.parse(job.availableAt)).toBe(start + 61_000);
    expect(await claimVerificationJob("worker-a")).toBeNull();
  });

  it("does not back off a non-retryable failure", async () => {
    const { submission } = await submitted();
    const jobId = await queue(submission.id);
    await claimVerificationJob("worker-a");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    await failVerificationJob(jobId, "worker-a", "unsupported artifact", false);
    expect(Date.parse((await state()).jobs[0].availableAt)).toBe(now);
  });

  it("reclaims a lease abandoned for over ten minutes", async () => {
    const { submission } = await submitted();
    const jobId = await queue(submission.id);
    await claimVerificationJob("worker-a");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 9 * 60_000);
    expect(await claimVerificationJob("worker-b")).toBeNull();
    vi.spyOn(Date, "now").mockReturnValue(now + 11 * 60_000);
    expect(await claimVerificationJob("worker-b")).toMatchObject({ job: { id: jobId, lockedBy: "worker-b", attempts: 2 } });
  });

  it("cancels a job whose submission is no longer awaiting verification", async () => {
    const { submission } = await submitted();
    // For example, the sponsor already reviewed it.
    await createPilotStore(directory).mutate(current => {
      Object.assign(current.submissions[0], { status: "rejected", review: { decision: "reject", reason: "Outside the brief's scope.", minutes: 5, reviewerName: "Owner", at: new Date().toISOString() } });
    });
    await queue(submission.id);
    expect(await claimVerificationJob("worker-a")).toBeNull();
    const cancelled = (await state()).jobs[0];
    expect(cancelled).toMatchObject({ status: "cancelled", errorMessage: "Submission is no longer eligible for queued verification." });
    expect(cancelled.finishedAt).toBeTruthy();
    // A finished job is never offered again.
    expect(await claimVerificationJob("worker-a")).toBeNull();
  });

  it("does not verify a submission twice: a requeued job for evidence already recorded is cancelled", async () => {
    const { submission } = await submitted();
    const jobId = await queue(submission.id);
    await claimVerificationJob("worker-a");
    await completeVerificationJob(jobId, "worker-a", evidence(submission.artifactHash));
    await queue(submission.id, { status: "queued" });
    expect(await claimVerificationJob("worker-a")).toBeNull();
    expect((await state()).jobs[0]).toMatchObject({ status: "cancelled" });
    expect((await state()).submissions[0]).toMatchObject({ status: "verified" });
  });

  it("derives the evidence outcome from every check", () => {
    expect(evidence("a".repeat(64)).outcome).toBe("passed");
    expect(evidence("a".repeat(64), false).outcome).toBe("failed");
    expect(workerEvidence({ artifactHash: "a".repeat(64), engine: "e", environment: "t", checks: [], metrics: [], logs: [], limitations: [], replayCommand: "r", elapsedMs: 0 }).outcome).toBe("failed");
  });
});
