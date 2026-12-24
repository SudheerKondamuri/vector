/**
 * Durable verification job processing (worker side).
 *
 * Lifecycle: queued → running → complete | queued (automatic retry with backoff) | unresolved.
 * - A round allows MAX_ROUND_ATTEMPTS attempts. Attempts that end in an infrastructure error, or whose
 *   worker disappears (lease expiry), count toward the round. An exhausted round makes the job unresolved.
 * - An authorized manual retry starts a new round (see verification.ts). After the last round the job is
 *   also marked escalated. Unresolved verification never becomes a failure or an eligibility.
 * - Claims use FOR UPDATE SKIP LOCKED and a fresh lease id. Results are accepted only from the holder of the
 *   current lease, so a stale worker cannot overwrite a newer attempt. Attempt records and evidence are
 *   immutable and keyed by (submission, attempt), which makes completion idempotent.
 */
import { largeResults } from "../work/large-results.ts";
import { checkDependencies, deliveredTree } from "../work/checks.ts";
import type { ChangeSummary } from "../work/changes.ts";
import type { Material } from "../work/records.ts";
import type { Boundary } from "../sandbox/protocol.ts";
import type { Launcher } from "../verification/launcher.ts";
import { checkNeeds, evaluateCheck, type CheckMaterials, type DeliveredTree } from "../verification/repository.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { resolve } from "node:path";
import type { Pool, PoolClient } from "pg";
import { poolFor } from "../platform/database.ts";
import { canonicalJson, sha256 } from "../platform/canonical.ts";
import { causeOfCode, evaluateSubmission, inputsFor, needsSandbox, type CriterionResult, type EvaluationInput, type SandboxRunner } from "../verification/engine.ts";
import { sandboxProfile, type SandboxProfile } from "../verification/profile.ts";
import { changedSinceLoad, liveEvaluator, snapshotEvaluator, type EvaluatorIdentity, type EvaluatorSnapshot, type MeasuredEvaluator } from "../verification/evaluator.ts";
import { LINEAGE_ID, releaseOf, type Compatibility } from "../verification/evaluator-lineage.ts";
import { checkCommitment, commitmentOf, hiddenCommitment, restrictedCriteria, sealedResult, type VerificationCommitment } from "./commitment.ts";
import { notify } from "./notifications.ts";

export const MAX_ROUND_ATTEMPTS = 3;
export const MAX_ROUNDS = 3;

function setting(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}
const leaseSeconds = () => setting("VECTOR_VERIFICATION_LEASE_SECONDS", 60, 2, 600);
/** Validates the verification job settings (throws with the variable name on a bad value). */
export function jobSettings() {
  return { leaseSeconds: leaseSeconds(), retryBaseMs: setting("VECTOR_VERIFICATION_RETRY_BASE_MS", 5000, 0, 600_000) };
}
/** Backoff before automatic attempt n+1 after n failed attempts in a round: base, 4·base, 16·base. */
export const backoffMs = (failed: number) => setting("VECTOR_VERIFICATION_RETRY_BASE_MS", 5000, 0, 600_000) * 4 ** (failed - 1);

type Job = { submission_id: string; status: string; attempt: number; round: number; round_attempts: number; worker_id: string | null; started_at: Date | null };
export type Claim = { submissionId: string; attempt: number; round: number; roundAttempts: number; leaseId: string; workerId: string; startedAt: Date };
type Context = { taskId: string; ownerId: string; operatorId: string; reviewers: string[]; manifestHash: string; bundleHash: string; input: EvaluationInput;
  /** Deliverables kept in the object store. */
  large?: { name: string; format: string; sha256: string }[];
  /** Files for the criteria that run commands. */
  checks?: { tree?: DeliveredTree; dependencies: CheckMaterials["dependencies"] };
  /** Committed input identities for the receipt: the plain digest, or for schema-4 hidden material only its commitment. */
  inputDigests: ({ name: string; sha256: string } | { name: string; commitment: string })[]; commitment?: VerificationCommitment | null };

export function workerIdentity() { return `${hostname().slice(0, 60)}:${process.pid}:${randomUUID().slice(0, 8)}`; }

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

async function parties(client: PoolClient, submissionId: string) {
  const { rows: [row] } = await client.query<{ taskId: string; ownerId: string; operatorId: string; manifest: Buffer }>(`SELECT s.task_id AS "taskId",
    t.owner_id AS "ownerId", s.operator_id AS "operatorId", m.content AS manifest FROM vector_competitive_submissions s
    JOIN vector_competitive_tasks t ON t.id = s.task_id JOIN vector_competitive_manifests m ON m.task_id = s.task_id WHERE s.id = $1`, [submissionId]);
  const review = JSON.parse(row.manifest.toString("utf8")).review as { primaryReviewerId: string | null; backupReviewerId: string | null };
  return { taskId: row.taskId, ownerId: row.ownerId, operatorId: row.operatorId, reviewers: [review.primaryReviewerId, review.backupReviewerId].filter(item => item !== null) };
}

/** Marks a job unresolved after its round is exhausted, escalating when no manual round remains. */
async function unresolve(client: PoolClient, submissionId: string, round: number, code: string) {
  const escalate = round >= MAX_ROUNDS;
  await client.query(`UPDATE vector_competitive_jobs SET status = 'unresolved', lease_id = NULL, lease_until = NULL, worker_id = NULL, started_at = NULL,
    unresolved_at = clock_timestamp(), escalated_at = CASE WHEN $2 THEN clock_timestamp() END, last_error = $3 WHERE submission_id = $1`, [submissionId, escalate, code]);
  const people = await parties(client, submissionId);
  await notify(client, { taskId: people.taskId, kind: "verification-unresolved", subject: `${submissionId}:${round}`,
    recipients: [people.operatorId, people.ownerId], detail: { submissionId, round, code } });
  if (escalate) await notify(client, { taskId: people.taskId, kind: "verification-escalated", subject: submissionId,
    recipients: [people.operatorId, people.ownerId, ...people.reviewers], detail: { submissionId, code } });
}

/** Claims the next runnable job, first recording any interrupted attempt whose lease expired. */
export async function claimJob(pool: Pool, workerId: string): Promise<Claim | "recovered" | null> {
  return inTransaction(pool, async client => {
    const { rows: [job] } = await client.query<Job>(`SELECT submission_id, status, attempt, round, round_attempts, worker_id, started_at
      FROM vector_competitive_jobs WHERE (status = 'queued' AND available_at <= clock_timestamp()) OR (status = 'running' AND lease_until <= clock_timestamp())
      ORDER BY available_at, submission_id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!job) return null;
    if (job.status === "running") {
      await client.query(`INSERT INTO vector_competitive_verification_attempts (submission_id, attempt, round, worker_id, started_at, outcome, error_code, diagnostic)
        VALUES ($1,$2,$3,$4,$5,'interrupted','worker-interrupted','The worker stopped renewing its lease before recording a result (crash, restart or lost database connection).')
        ON CONFLICT DO NOTHING`, [job.submission_id, job.attempt, job.round, job.worker_id ?? "unknown", job.started_at ?? new Date()]);
      if (job.round_attempts >= MAX_ROUND_ATTEMPTS) {
        await unresolve(client, job.submission_id, job.round, "worker-interrupted");
        return "recovered";
      }
    }
    const leaseId = randomUUID();
    const { rows: [claimed] } = await client.query<{ attempt: number; round: number; round_attempts: number; started_at: Date }>(`UPDATE vector_competitive_jobs
      SET status = 'running', attempt = attempt + 1, round_attempts = round_attempts + 1, lease_id = $2, worker_id = $3,
        started_at = clock_timestamp(), lease_until = clock_timestamp() + make_interval(secs => $4)
      WHERE submission_id = $1 RETURNING attempt, round, round_attempts, started_at`, [job.submission_id, leaseId, workerId, leaseSeconds()]);
    return { submissionId: job.submission_id, attempt: claimed.attempt, round: claimed.round, roundAttempts: claimed.round_attempts, leaseId, workerId, startedAt: claimed.started_at };
  });
}

/** Renews the lease. Returns false once another worker owns the job. */
export async function heartbeat(pool: Pool, claim: Claim) {
  const result = await pool.query(`UPDATE vector_competitive_jobs SET lease_until = clock_timestamp() + make_interval(secs => $3)
    WHERE submission_id = $1 AND lease_id = $2 AND status = 'running'`, [claim.submissionId, claim.leaseId, leaseSeconds()]);
  return Boolean(result.rowCount);
}

/** Loads the committed criteria, artifacts and inputs. Inputs are checked against the manifest's digests. */
export async function loadContext(pool: Pool, submissionId: string): Promise<Context> {
  const client = await pool.connect();
  try {
    const people = await parties(client, submissionId);
    const { rows: [row] } = await client.query<{ manifest: Buffer; manifestHash: string; bundleHash: string }>(`SELECT m.content AS manifest, m.digest AS "manifestHash",
      s.bundle_hash AS "bundleHash" FROM vector_competitive_submissions s JOIN vector_competitive_manifests m ON m.task_id = s.task_id WHERE s.id = $1`, [submissionId]);
    const manifest = JSON.parse(row.manifest.toString("utf8")) as { criteria: EvaluationInput["criteria"];
      inputs: { id?: string; name: string; sha256?: string; commitment?: string; visibility?: "public" | "hidden" }[];
      schemaVersion?: number; verification?: VerificationCommitment; materials?: Material[] };
    const { rows: artifacts } = await client.query<EvaluationInput["artifacts"][number]>(`SELECT name, format, digest AS sha256,
      replace(encode(content, 'base64'), E'\\n', '') AS base64 FROM vector_competitive_artifacts WHERE submission_id = $1 AND content IS NOT NULL ORDER BY name COLLATE "C"`, [submissionId]);
    // Change sets and files stay in the object store: the text evaluator never receives them.
    const { rows: stored } = await client.query<{ name: string; format: string; sha256: string; snapshotId: string | null; change: ChangeSummary | null }>(`SELECT name, format, digest AS sha256, snapshot_id AS "snapshotId", change FROM vector_competitive_artifacts WHERE submission_id = $1 AND content IS NULL`, [submissionId]);
    const large = stored.map(({ name, format, sha256 }) => ({ name, format, sha256 }));
    let checks: Context["checks"];
    if (manifest.criteria.some(checkNeeds)) {
      const changes = stored.find(item => item.snapshotId && item.change);
      checks = { dependencies: await checkDependencies(client, people.taskId, manifest.criteria, manifest.materials ?? []),
        ...(changes ? { tree: await deliveredTree(client, people.taskId, { snapshotId: changes.snapshotId!, sha256: changes.sha256, change: changes.change! }) } : {}) };
    }
    const names = inputsFor(manifest.criteria);
    const { rows: inputs } = await client.query<EvaluationInput["artifacts"][number]>(`SELECT name, format, digest AS sha256,
      replace(encode(content, 'base64'), E'\\n', '') AS base64 FROM vector_competitive_inputs WHERE task_id = $1 AND name = ANY($2) ORDER BY name COLLATE "C"`, [people.taskId, names]);
    const salted = manifest.inputs.filter(item => item.commitment);
    const salts = new Map(salted.length ? (await client.query<{ name: string; salt: Buffer }>(`SELECT i.name, h.salt FROM vector_competitive_hidden_salts h
      JOIN vector_competitive_inputs i ON i.id = h.input_id WHERE i.task_id = $1`, [people.taskId])).rows.map(item => [item.name, item.salt]) : []);
    const integrity = (name: string) => Object.assign(new Error(`Committed input ${name} is missing or does not match the manifest.`), { code: "input-integrity" });
    const inputDigests = names.map(name => {
      const committed = manifest.inputs.find(item => item.name === name);
      const stored = inputs.find(item => item.name === name);
      if (!committed || !stored) throw integrity(name);
      // Visibility comes from the committed manifest, never from mutable state.
      if (committed.visibility === "hidden") stored.visibility = "hidden";
      if (committed.commitment) {
        // Schema-4 hidden material: the stored bytes must open the salted commitment.
        const salt = salts.get(name);
        if (!salt || hiddenCommitment(salt, Buffer.from(stored.base64, "base64")) !== committed.commitment) throw integrity(name);
        return { name, commitment: committed.commitment };
      }
      if (stored.sha256 !== committed.sha256) throw integrity(name);
      return { name, sha256: committed.sha256! };
    });
    return { ...people, manifestHash: row.manifestHash, bundleHash: row.bundleHash, input: { criteria: manifest.criteria, artifacts, inputs }, large, checks, inputDigests,
      commitment: commitmentOf(manifest) };
  } finally { client.release(); }
}

/**
 * Pure adapters run in a separate, memory- and time-bounded Node process with an empty environment, from the attempt's
 * evaluator snapshot when there is one (the code whose digest was measured).
 */
function pureInChild(input: EvaluationInput, snapshot?: EvaluatorSnapshot) {
  return new Promise<CriterionResult[]>((succeed, reject) => {
    const entry = snapshot ? snapshot.path("worker/competitive-evaluate.ts") : resolve("worker/competitive-evaluate.ts");
    const child = execFile(process.execPath, ["--max-old-space-size=192", entry], {
      env: { NODE_ENV: "production" }, timeout: 10_000, maxBuffer: 1024 * 1024, killSignal: "SIGKILL",
    }, (error, stdout) => {
      if (error) { reject(Object.assign(new Error("The isolated evaluator process failed or exceeded its runtime bounds."), { code: (error as { killed?: boolean }).killed ? "verifier-timeout" : "verifier-crashed" })); return; }
      try {
        const output = JSON.parse(stdout);
        if (!Array.isArray(output) || output.length !== input.criteria.length) throw new Error();
        succeed(output);
      } catch { reject(Object.assign(new Error("The isolated evaluator returned an invalid response."), { code: "invalid-verifier-output" })); }
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(JSON.stringify(input));
  });
}

export interface Engine {
  pure: (input: EvaluationInput, snapshot?: EvaluatorSnapshot) => Promise<CriterionResult[]>;
  sandbox: SandboxRunner;
  /** Runs committed commands on a repository. */
  launcher?: Launcher;
  /** What separates submitted code from this host. */
  boundary?: () => Promise<Boundary | null>;
  profile: () => SandboxProfile | null;
  /** Identity of the evaluator, for engines without snapshots (tests). */
  evaluator?: () => EvaluatorIdentity;
  /** A private copy of the measured evaluator files for one attempt (the default engine). */
  snapshot?: () => Promise<EvaluatorSnapshot>;
  /** The evaluator files as measured when this process loaded them (the default engine). */
  loaded?: MeasuredEvaluator;
  /** The sandbox runner that mounts the snapshot's entry files. */
  sandboxFrom?: (snapshot: EvaluatorSnapshot) => SandboxRunner;
}
const diskEvaluator = () => liveEvaluator();
let loadedEvaluator: MeasuredEvaluator | null = null;
/**
 * The worker's engine. Every attempt measures the evaluator files once and runs the bounded evaluator process and the
 * sandbox entry files from a private copy of exactly those bytes. Evaluator modules loaded into this process are
 * measured once, after they are imported (the worker calls this at start); an attempt is refused when they no longer
 * match the files on disk, because the process would then run code other than the code it measures.
 */
export const defaultEngine = async (): Promise<Engine> => {
  const { runNodeTests } = await import("../verification/sandbox.ts");
  const { launcherOver } = await import("../verification/launcher.ts");
  const { sandboxSource } = await import("../sandbox/select.ts");
  const { open, boundary } = sandboxSource();
  loadedEvaluator ??= liveEvaluator();
  return { pure: pureInChild, sandbox: (profile, files, config, hidden) => runNodeTests(profile, files, config, hidden, undefined, open), launcher: launcherOver(open), boundary, profile: () => sandboxProfile(), snapshot: () => snapshotEvaluator(), loaded: loadedEvaluator,
    sandboxFrom: snapshot => (profile, files, config, hidden) => runNodeTests(profile, files, config, hidden, {
      harness: snapshot.path("lib/verification/sandbox-harness.mjs"), runner: snapshot.path("lib/verification/sandbox-runner.mjs"),
      reporter: snapshot.path("lib/verification/sandbox-reporter.mjs") }, open) };
};

function limitations(criteria: EvaluationInput["criteria"], isolation: unknown) {
  const executes = criteria.some(criterion => needsSandbox(criterion.method));
  return [
    "Only the committed criteria listed here were evaluated. Results do not establish quality or correctness beyond them.",
    executes ? `Submitted code ran only inside the network-isolated, resource-limited sandbox recorded in the environment. ${isolation === "microvm" ? "Each check had a virtual machine of its own." : "Container isolation is not a hardware boundary."}`
      : "No submitted content was executed; artifacts were parsed as inert data.",
  ];
}

export type AttemptOutcome = { status: "evaluated" | "execution-error"; results: CriterionResult[]; logs: string[]; code: string | null; diagnostic: string | null; environment: Record<string, unknown> };

/** Codes that cannot change on retry: the job goes unresolved at once. */
const PERMANENT_CODES = new Set(["evaluator-quarantined"]);

/** Performs one evaluation attempt. Infrastructure problems are returned as execution-error, never thrown. */
export async function evaluateAttempt(context: Context, engine: Engine): Promise<AttemptOutcome> {
  let snapshot: EvaluatorSnapshot | undefined;
  if (engine.snapshot) {
    try { snapshot = await engine.snapshot(); }
    catch (error) { return attemptFailure(context, "evaluator-mismatch", `The worker could not measure its evaluator code: ${(error as Error).message}`); }
  }
  try { return await evaluateWith(context, engine, snapshot); }
  finally { await snapshot?.dispose().catch(() => undefined); }
}

function attemptFailure(context: Context, code: string, message: string, environment: Record<string, unknown> = { runtime: process.version }): AttemptOutcome {
  return { status: "execution-error", code, diagnostic: message, logs: [message], environment,
    results: context.input.criteria.map(item => item.method === "sponsor-review@1" ? { criterion: item.id, method: item.method, status: "pending-human-review" as const }
      : { criterion: item.id, method: item.method, status: "execution-error" as const, code, cause: causeOfCode(code), summary: message }) };
}

async function evaluateWith(context: Context, engine: Engine, snapshot: EvaluatorSnapshot | undefined): Promise<AttemptOutcome> {
  const { input } = context;
  let profile: SandboxProfile | null = null;
  const sandboxNeeded = input.criteria.some(criterion => needsSandbox(criterion.method));
  const environment = { runtime: process.version, adapters: [...new Set(input.criteria.map(item => item.method))].sort(),
    boundary: "bounded child Node process (pure adapters)", sandbox: null as null | { image: string; runtime: string } };
  const failAll = (code: string, message: string) => attemptFailure(context, code, message, environment);
  try { if (sandboxNeeded) profile = engine.profile(); }
  catch (error) { return failAll("sandbox-misconfigured", `The sandbox configuration is invalid: ${(error as Error).message}`); }
  let live: EvaluatorIdentity;
  try { live = snapshot ? snapshot.identity : (engine.evaluator ?? diskEvaluator)(); }
  catch (error) { return failAll("evaluator-mismatch", `The worker could not identify its evaluator code: ${(error as Error).message}`); }
  if (snapshot && engine.loaded) {
    const changed = changedSinceLoad(engine.loaded, snapshot.identity);
    if (changed.length) return failAll("evaluator-mismatch", `The evaluator files ${changed.join(", ")} changed after this worker loaded them. Restart the worker, then retry verification.`);
  }
  const commitment = context.commitment ?? null;
  // An agreement committed to another release (or, before schema 3, to none) is evaluated only where the lineage
  // records the current code as that release's code for the method; other criteria are quarantined, never re-judged.
  const committedDigest = commitment ? commitment.evaluator.digest : null;
  let quarantine = new Map<string, string>();
  if (committedDigest !== live.digest) {
    const release = releaseOf(committedDigest);
    if (!release) {
      const problem = checkCommitment(commitment, input.criteria, live, profile);
      if (problem) return failAll(problem.code, problem.message);
    } else {
      const decisions = Object.fromEntries(input.criteria.map(criterion => [criterion.id, release.rule(criterion)])) as Record<string, Compatibility>;
      quarantine = new Map(Object.entries(decisions).flatMap(([id, decision]) => decision.status === "quarantined" ? [[id, decision.reason]] : []));
      Object.assign(environment, { compatibility: { lineage: LINEAGE_ID, committed: { version: release.version, digest: release.digest },
        executed: { version: live.version, digest: live.digest }, criteria: decisions } });
    }
  }
  if (commitment) {
    // Configuration digests and the sandbox runtime are checked against the commitment whatever the evaluator release.
    const problem = checkCommitment(commitment, input.criteria, { ...commitment.evaluator }, profile);
    if (problem) return failAll(problem.code, problem.message);
    // The committed image is the environment; the deployment setting only enables the runtime.
    if (profile) profile = { runtime: profile.runtime, image: commitment.environment.sandbox?.image ?? profile.image, environments: commitment.environment.checks?.images ?? {} };
    Object.assign(environment, { evaluator: live, committed: commitment.environment });
  }
  if (profile) {
    if (commitment?.environment.checks) Object.assign(environment, { checks: { runtime: profile.runtime, images: profile.environments! } });
    // Agreements before schema 5 always name the image; later ones only when a criterion uses it.
    environment.sandbox = commitment?.environment.checks && !commitment.environment.sandbox ? null : { image: profile.image, runtime: profile.runtime };
    const isolation = await engine.boundary?.() ?? null;
    if (isolation) Object.assign(environment, { isolation });
    environment.boundary = `bounded child Node process (pure adapters); ${isolation === "microvm" ? "virtual machine" : `${profile.runtime} sandbox`} (criteria that run submitted code)`;
  }
  const byPeople = largeResults(input.criteria, context.large ?? []);
  const runnable: EvaluationInput = { ...input, criteria: input.criteria.filter(criterion => !quarantine.has(criterion.id) && !byPeople.some(result => result.criterion === criterion.id) && !checkNeeds(criterion)) };
  let results: CriterionResult[] = [];
  let logs: string[] = [];
  if (runnable.criteria.length) {
    let pure: CriterionResult[];
    try { pure = await engine.pure(runnable, snapshot); }
    catch (error) { return failAll((error as { code?: string }).code ?? "verifier-crashed", (error as Error).message); }
    ({ results, logs } = await evaluateSubmission(runnable, pure, profile, snapshot && engine.sandboxFrom ? engine.sandboxFrom(snapshot) : engine.sandbox));
  }
  results.push(...byPeople);
  const inputs = new Map((input.inputs ?? []).map(item => [item.name, Buffer.from(item.base64, "base64")]));
  for (const criterion of input.criteria.filter(item => checkNeeds(item) && !quarantine.has(item.id) && !byPeople.some(result => result.criterion === item.id))) {
    const artifact = input.artifacts.find(item => item.name === criterion.deliverable);
    const subject = { artifactHash: artifact?.sha256 ?? context.large?.find(item => item.name === criterion.deliverable)?.sha256 ?? "", tree: context.checks?.tree, ...(artifact ? { content: Buffer.from(artifact.base64, "base64") } : {}) };
    try {
      const checked = await evaluateCheck(criterion, subject, { inputs, dependencies: context.checks?.dependencies ?? new Map(), images: profile?.environments ?? {} }, engine.launcher!);
      results.push(checked.result);
      logs.push(...checked.logs);
    } catch (error) {
      const summary = (error as Error).message.slice(0, 300);
      results.push({ criterion: criterion.id, method: criterion.method, status: "execution-error", code: "input-integrity", cause: causeOfCode("input-integrity"), summary });
      logs.push(`${criterion.id}: input-integrity: ${summary}`);
    }
  }
  for (const [id, reason] of quarantine) {
    const criterion = input.criteria.find(item => item.id === id)!;
    const summary = `Not evaluated: the agreement committed an evaluator release whose ${criterion.method} is quarantined (${reason}). It is not re-judged by newer code; see the evaluator compatibility record.`;
    results.push({ criterion: id, method: criterion.method, status: "execution-error", code: "evaluator-quarantined", cause: causeOfCode("evaluator-quarantined"), summary });
    logs.push(`${id}: evaluator-quarantined`);
  }
  results.sort((left, right) => input.criteria.findIndex(item => item.id === left.criterion) - input.criteria.findIndex(item => item.id === right.criterion));
  const errors = results.filter(item => item.status === "execution-error");
  return { status: errors.length ? "execution-error" : "evaluated", results, logs, environment,
    code: errors[0]?.code ?? null, diagnostic: errors[0]?.summary ?? null };
}

/**
 * Records an attempt. Returns false without writing anything if the lease was lost. Transitions: evaluated →
 * complete; execution-error → queued with backoff, or unresolved when the round is exhausted.
 */
/**
 * Builds the receipt bytes. Agreements of manifest schema 3 get receipt version 3: it binds the evaluator, the
 * committed environment and configuration digests, hidden-material commitments and failure causes, and reduces
 * criteria that used hidden material to counts, moving their full results and logs to a restricted record whose
 * digest it carries. Older agreements keep receipt version 2 exactly as before (without causes) so recorded
 * receipts and their replays stay comparable.
 */
export function receiptFor(claim: Pick<Claim, "submissionId" | "attempt" | "round">, context: Context, outcome: AttemptOutcome) {
  // Each check that runs commands limits its own output, so one cannot push out another.
  const logs = outcome.logs.slice(0, context.commitment?.environment.checks ? 2000 : 200).map(line => line.slice(0, 500));
  const common = { submissionId: claim.submissionId, attempt: claim.attempt, round: claim.round, status: outcome.status,
    bundleHash: context.bundleHash, manifestHash: context.manifestHash, inputs: context.inputDigests };
  const replay = "vector evidence replay-competitive BUNDLE.json --expected-root SHA256 [--sandbox]";
  const commitment = context.commitment ?? null;
  if (!commitment) {
    const results = outcome.results.map(({ cause: _cause, ...result }) => result);
    return { receipt: Buffer.from(canonicalJson({ version: 2, ...common, results, logs, limitations: limitations(context.input.criteria, outcome.environment.isolation), environment: outcome.environment,
      replay: "node cli/vector.ts evidence replay-competitive BUNDLE.json --expected-root SHA256 [--sandbox]" })), restricted: null };
  }
  const sealed = restrictedCriteria(commitment);
  const isSealed = (line: string) => [...sealed].some(id => line.startsWith(`${id}: `));
  const restrictedResults = outcome.results.filter(result => sealed.has(result.criterion));
  const restricted = restrictedResults.length ? Buffer.from(canonicalJson({ version: 1, submissionId: claim.submissionId, attempt: claim.attempt,
    results: restrictedResults, logs: logs.filter(isSealed) })) : null;
  const results = outcome.results.map(result => sealed.has(result.criterion) ? sealedResult(result) : result);
  return { restricted, receipt: Buffer.from(canonicalJson({ version: 3, ...common,
    evaluator: commitment.evaluator, environment: outcome.environment, dependencyPolicy: commitment.dependencyPolicy.id,
    criteria: commitment.criteria.map(({ id, configDigest, hidden }) => ({ id, configDigest, hidden })), hiddenMaterials: commitment.hiddenMaterials,
    results, logs: logs.filter(line => !isSealed(line)), restricted: restricted ? { digest: sha256(restricted), criteria: [...sealed].sort() } : null,
    limitations: [...limitations(context.input.criteria, outcome.environment.isolation), ...(sealed.size ? ["Criteria that used hidden evaluation material show counts only; their full diagnostics are in the restricted record bound by digest, readable by the sponsor and appointed reviewers."] : [])],
    replay })) };
}

export async function recordAttempt(pool: Pool, claim: Claim, context: Context, outcome: AttemptOutcome) {
  const { receipt, restricted } = receiptFor(claim, context, outcome);
  return inTransaction(pool, async client => {
    const { rows: [job] } = await client.query<{ round_attempts: number }>(`SELECT round_attempts FROM vector_competitive_jobs
      WHERE submission_id = $1 AND lease_id = $2 AND status = 'running' FOR UPDATE`, [claim.submissionId, claim.leaseId]);
    if (!job) return false;
    await client.query("INSERT INTO vector_competitive_evidence (submission_id, attempt, content) VALUES ($1,$2,$3)", [claim.submissionId, claim.attempt, receipt]);
    if (restricted) await client.query("INSERT INTO vector_competitive_restricted_evidence (submission_id, attempt, content) VALUES ($1,$2,$3)", [claim.submissionId, claim.attempt, restricted]);
    await client.query(`INSERT INTO vector_competitive_verification_attempts (submission_id, attempt, round, worker_id, started_at, outcome, error_code, diagnostic, evidence_digest)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [claim.submissionId, claim.attempt, claim.round, claim.workerId, claim.startedAt, outcome.status,
      outcome.code, outcome.diagnostic?.slice(0, 2000) ?? null, sha256(receipt)]);
    if (outcome.status === "evaluated") {
      await client.query(`UPDATE vector_competitive_jobs SET status = 'complete', lease_id = NULL, lease_until = NULL, worker_id = NULL, started_at = NULL,
        last_error = NULL WHERE submission_id = $1`, [claim.submissionId]);
      await notify(client, { taskId: context.taskId, kind: "verification-complete", subject: claim.submissionId, recipients: [context.operatorId, context.ownerId],
        detail: { submissionId: claim.submissionId, attempt: claim.attempt } });
    } else if (job.round_attempts >= MAX_ROUND_ATTEMPTS || outcome.results.some(item => item.status === "execution-error")
      && outcome.results.every(item => item.status !== "execution-error" || PERMANENT_CODES.has(item.code ?? ""))) {
      await unresolve(client, claim.submissionId, claim.round, outcome.code ?? "execution-error");
    } else {
      await client.query(`UPDATE vector_competitive_jobs SET status = 'queued', lease_id = NULL, lease_until = NULL, worker_id = NULL, started_at = NULL,
        last_error = $2, available_at = clock_timestamp() + make_interval(secs => $3::double precision / 1000) WHERE submission_id = $1`,
      [claim.submissionId, outcome.code, backoffMs(job.round_attempts)]);
    }
    return true;
  });
}

/** Claims and processes at most one job. Returns false when nothing was runnable. */
export async function runCompetitiveJob(database = process.env.DATABASE_URL, options: { workerId?: string; engine?: Engine } = {}) {
  if (!database) return false;
  const pool = poolFor(database);
  const claim = await claimJob(pool, options.workerId ?? workerIdentity());
  if (!claim) return false;
  if (claim === "recovered") return true;
  const timer = setInterval(() => { heartbeat(pool, claim).catch(() => undefined); }, Math.max(1000, leaseSeconds() * 1000 / 3));
  try {
    let outcome: AttemptOutcome;
    let context: Context;
    try { context = await loadContext(pool, claim.submissionId); }
    catch (error) {
      // Corrupt committed data cannot be repaired by retrying, but it is still not the participant's failure.
      const people = await inTransaction(pool, client => parties(client, claim.submissionId));
      context = { ...people, manifestHash: "", bundleHash: "", input: { criteria: [], artifacts: [] }, inputDigests: [] };
      const code = (error as { code?: string }).code === "input-integrity" ? "input-integrity" : "context-unavailable";
      outcome = { status: "execution-error", results: [], logs: [(error as Error).message], code, diagnostic: (error as Error).message, environment: { runtime: process.version } };
      await recordAttempt(pool, claim, context, outcome);
      return true;
    }
    outcome = await evaluateAttempt(context, options.engine ?? await defaultEngine());
    await recordAttempt(pool, claim, context, outcome);
    return true;
  } finally { clearInterval(timer); }
}

