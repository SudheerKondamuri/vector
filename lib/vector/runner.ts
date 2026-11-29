import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { REFERENCE_COMMIT, REFERENCE_PATH, type EvidenceCheck, type GasMetric } from "../pilot-types.ts";
import { validatePatch } from "../pilot-verifier/patch.ts";
import { REFERENCE_SOURCE_SHA256 } from "../pilot-verifier/reference.ts";
import { canonicalJson, commitment, parseStrictJson, sha256 } from "./canonical.ts";

export const RUNNER_LIMITS = Object.freeze({ cpu: 1, memoryMb: 768, pids: 64, timeMs: 30_000, outputBytes: 131_072, scratchMb: 16 });
export type RunnerMode = "container" | "development-reference";
export type VectorRunResult = {
  schemaVersion: 1;
  manifestHash: string;
  artifactHash: string;
  inputHash: string;
  outcome: "passed" | "failed" | "inconclusive";
  reason: string;
  checks: (EvidenceCheck & { id: string })[];
  metrics: GasMetric[];
  logs: string[];
  environment: Record<string, unknown>;
  runner: { mode: RunnerMode; identity: string; isolation: string };
  resources: { elapsedMs: number; outputBytes: number; limits: typeof RUNNER_LIMITS };
  generatedAt: string;
};

export const MATERIAL_PATHS = ["scripts/reference-worker.mjs", "lib/pilot-types.ts", "lib/pilot-verifier/reference.ts", "lib/pilot-verifier/patch.ts", `fixtures/reference/${REFERENCE_PATH}`, "package-lock.json", "verifier/reference.Dockerfile", "package.json"];

export function referenceMaterials(): Record<string, string> {
  const materials = Object.fromEntries(MATERIAL_PATHS.filter((path) => path !== "package.json").map((path) => [path, readFileSync(resolve(process.cwd(), path), "utf8")]));
  const packageJson = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8"));
  // Preserve override rules needed by npm ci while excluding application scripts.
  materials["package.json"] = canonicalJson(Object.fromEntries(["name", "version", "private", "engines", "overrides", "dependencies", "devDependencies"].filter((key) => Object.hasOwn(packageJson, key)).map((key) => [key, packageJson[key]])));
  return materials;
}

export function referenceMetadata(imageDigest = process.env.VECTOR_VERIFIER_IMAGE ?? "development-reference") {
  const materials = referenceMaterials();
  const sources = Object.fromEntries(Object.entries(materials).filter(([path]) => path !== "package-lock.json").map(([path, content]) => [path, `sha256:${sha256(content)}`]));
  return {
    id: "solidity-reference-v1", sourceDigest: commitment(sources), imageDigest,
    dependencyDigest: `sha256:${sha256(materials["package-lock.json"])}`,
    compiler: "0.8.30+commit.73712a01.Emscripten.clang", architecture: process.arch,
    sourceSha256: REFERENCE_SOURCE_SHA256, baseCommit: REFERENCE_COMMIT, sourcePath: REFERENCE_PATH
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function safe(error: unknown): string {
  return String(error instanceof Error ? error.message : error).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 1000);
}

class RunnerProcessError extends Error {
  readonly stdout: string;
  readonly stderr: string;
  readonly outputBytes: number;
  constructor(message: string, stdout: string, stderr: string, outputBytes: number) {
    super(message); this.stdout = stdout; this.stderr = stderr; this.outputBytes = outputBytes;
  }
}

/** Host-side primitive for reviewed commands only; task input must never select its arguments. */
export async function runBoundedProcess(command: string, args: string[], cwd: string, input: string, timeout: number = RUNNER_LIMITS.timeMs): Promise<{ stdout: string; stderr: string; bytes: number }> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(command, args, { cwd, detached: process.platform !== "win32", shell: false, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", NODE_ENV: "production", LANG: "C", LC_ALL: "C", TZ: "UTC" }, stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = []; const stderr: Buffer[] = [];
    let bytes = 0; let failure: Error | undefined;
    const kill = () => {
      try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch { /* Already reaped. */ }
    };
    const timer = setTimeout(() => { failure = new Error("Runner timeout; no completed result"); kill(); }, timeout);
    const capture = (chunks: Buffer[], chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > RUNNER_LIMITS.outputBytes) {
        const remaining = Math.max(0, RUNNER_LIMITS.outputBytes - (bytes - chunk.length));
        if (remaining) chunks.push(chunk.subarray(0, remaining));
        failure ??= new Error("Runner output limit exceeded"); kill(); return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => capture(stdout, chunk));
    child.stderr.on("data", (chunk: Buffer) => capture(stderr, chunk));
    child.stdin.on("error", () => { /* A child that exits early closes stdin. */ });
    child.once("error", (error) => { clearTimeout(timer); kill(); reject(error); });
    child.once("close", (code, signal) => {
      clearTimeout(timer); kill();
      const out = Buffer.concat(stdout).toString("utf8"); const err = Buffer.concat(stderr).toString("utf8");
      if (failure) reject(new RunnerProcessError(failure.message, out, err, bytes));
      else if (code !== 0) reject(new RunnerProcessError(`Runner exited ${signal ?? code}: ${safe(err)}`, out, err, bytes));
      else resolveResult({ stdout: out, stderr: err, bytes });
    });
    child.stdin.end(input);
  });
}

/** Fixed arguments; never allow a task or artifact to choose a command, mount, or network. */
export function containerArguments(image: string, stage: string, name: string): string[] {
  if (!/^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(image)) throw new Error("Container execution requires an immutable image digest");
  return ["run", "--rm", "--pull=never", "--name", name, "--network=none", "--read-only", "--user=10001:10001", "--cap-drop=ALL", "--security-opt=no-new-privileges", `--cpus=${RUNNER_LIMITS.cpu}`, `--memory=${RUNNER_LIMITS.memoryMb}m`, `--memory-swap=${RUNNER_LIMITS.memoryMb}m`, `--pids-limit=${RUNNER_LIMITS.pids}`, "--ulimit=nofile=128:128", "--ulimit=core=0:0", `--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=${RUNNER_LIMITS.scratchMb}m`, "--mount", `type=bind,src=${stage},dst=/work,readonly`, "--workdir=/work", "--env=NODE_ENV=production", "--env=LANG=C", "--env=LC_ALL=C", "--env=TZ=UTC", "--entrypoint=node", "-i", image, "--max-old-space-size=512", "--disable-proto=throw", "--no-warnings", "/work/scripts/reference-worker.mjs"];
}

export async function runVerification(options: { manifest: Record<string, unknown>; patch: string; mode?: RunnerMode; image?: string; materials?: Record<string, string> }): Promise<VectorRunResult> {
  const { manifest, patch } = options;
  const started = performance.now();
  const adapter = record(manifest.adapter); const inputs = record(manifest.inputs); const declaredEnvironment = record(manifest.environment);
  const mode = options.mode ?? "container";
  const image = options.image ?? String(adapter.imageDigest ?? process.env.VECTOR_VERIFIER_IMAGE ?? "");
  const result: VectorRunResult = {
    schemaVersion: 1, manifestHash: commitment(manifest), artifactHash: `sha256:${sha256(patch)}`, inputHash: `sha256:${REFERENCE_SOURCE_SHA256}`,
    outcome: "inconclusive", reason: "Runner has not completed", checks: [], metrics: [], logs: [],
    environment: { architecture: process.arch, compiler: "0.8.30+commit.73712a01.Emscripten.clang", seed: 0, locale: "C", timezone: "UTC", imageDigest: mode === "container" ? image : "development-reference" },
    runner: { mode, identity: "vector-solidity-reference-v1", isolation: mode === "container" ? "Offline non-root container with fixed resource limits" : "Development only: bounded child process, no OS filesystem or network sandbox" },
    resources: { elapsedMs: 0, outputBytes: 0, limits: RUNNER_LIMITS }, generatedAt: new Date().toISOString()
  };
  let stage: string | undefined;
  const containerName = `vector-reference-${randomUUID()}`;
  try {
    const metadata = referenceMetadata(image);
    if (adapter.id !== metadata.id || adapter.sourceDigest !== metadata.sourceDigest || adapter.dependencyDigest !== metadata.dependencyDigest) throw new Error("Environment mismatch: adapter source or dependencies differ from the reviewed adapter");
    if (inputs.sourceSha256 !== REFERENCE_SOURCE_SHA256 || inputs.baseCommit !== REFERENCE_COMMIT || inputs.sourcePath !== REFERENCE_PATH) throw new Error("Input/policy mismatch: reference source commitment is unsupported");
    for (const [key, actual] of Object.entries(result.environment)) {
      const expected = key === "imageDigest" ? adapter.imageDigest : declaredEnvironment[key];
      if (expected !== undefined && expected !== actual) throw new Error(`Environment mismatch: ${key}`);
    }
    const limits = record(manifest.limits);
    for (const [key, actual] of Object.entries(RUNNER_LIMITS)) if (limits[key] !== undefined && limits[key] !== actual) throw new Error(`Input/policy mismatch: unsupported ${key} limit`);
    const threshold = record(manifest.acceptance).minImprovementPct ?? manifest.minImprovementPct;
    if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0 || threshold > 100) throw new Error("Input/policy mismatch: invalid improvement threshold");
    try { validatePatch(patch, [REFERENCE_PATH]); }
    catch (error) {
      result.outcome = "failed"; result.reason = "Artifact does not meet the committed patch scope";
      result.checks = [{ id: "patch-scope", name: "Patch scope", passed: false, detail: safe(error) }];
      return result;
    }
    const reviewed = referenceMaterials(); const materials = options.materials ?? reviewed;
    for (const path of MATERIAL_PATHS) if (materials[path] !== reviewed[path]) throw new Error(`Missing material or environment mismatch: ${path}`);
    stage = await mkdtemp(join(tmpdir(), "vector-reference-"));
    await chmod(stage, 0o755);
    for (const path of MATERIAL_PATHS) {
      const target = join(stage, path);
      await mkdir(dirname(target), { recursive: true }); await writeFile(target, materials[path], { mode: 0o444 });
    }
    await symlink(mode === "container" ? "/opt/vector/node_modules" : resolve(process.cwd(), "node_modules"), join(stage, "node_modules"));
    const args = mode === "container" ? containerArguments(image, stage, containerName) : ["--max-old-space-size=512", "--disable-proto=throw", "--no-warnings", join(stage, "scripts/reference-worker.mjs")];
    const output = await runBoundedProcess(mode === "container" ? "docker" : process.execPath, args, stage, canonicalJson({ patch, artifactHash: sha256(patch), minImprovementPct: threshold, commit: REFERENCE_COMMIT }));
    result.resources.outputBytes = output.bytes;
    result.logs = [output.stdout, ...(output.stderr ? [output.stderr] : [])];
    const proof = record(parseStrictJson(output.stdout));
    if (proof.protocolVersion !== 1 || proof.artifactHash !== sha256(patch) || proof.baselineSourceSha256 !== REFERENCE_SOURCE_SHA256 || !Array.isArray(proof.checks) || !proof.checks.length || proof.checks.length > 80 || !Array.isArray(proof.metrics) || proof.metrics.length > 20 || !Array.isArray(proof.logs)) throw new Error("Invalid runner evidence schema or committed hashes");
    const checkIds = new Set<string>();
    result.checks = proof.checks.map((entry: unknown) => {
      const check = record(entry);
      if (typeof check.name !== "string" || check.name.length > 160 || typeof check.passed !== "boolean" || typeof check.detail !== "string" || check.detail.length > 8000) throw new Error("Invalid runner check");
      const id = `check-${sha256(check.name).slice(0, 16)}`;
      if (checkIds.has(id)) throw new Error("Duplicate runner check identifier"); checkIds.add(id);
      return { id, name: check.name, passed: check.passed, detail: check.detail };
    });
    const metricNames = new Set<string>();
    result.metrics = proof.metrics.map((entry: unknown) => {
      const metric = record(entry);
      if (typeof metric.name !== "string" || metricNames.has(metric.name) || !Number.isSafeInteger(metric.baseline) || !Number.isSafeInteger(metric.candidate) || Number(metric.baseline) < 0 || Number(metric.candidate) < 0) throw new Error("Invalid runner metric");
      metricNames.add(metric.name);
      const baseline = Number(metric.baseline); const candidate = Number(metric.candidate);
      return { name: metric.name, baseline, candidate, improvementPct: baseline === 0 ? 0 : (baseline - candidate) / baseline * 100 };
    });
    result.environment.node = String(proof.environment ?? "").match(/^Node ([^;]+)/)?.[1] ?? "unknown";
    if (declaredEnvironment.node !== undefined && declaredEnvironment.node !== result.environment.node) throw new Error("Environment mismatch: Node version");
    const workerFailure = result.checks.find((check) => check.name === "Controlled reference worker completion");
    if (workerFailure && /version|missing|ENOENT|out of memory|allocation|module|startup/i.test(workerFailure.detail)) throw new Error(workerFailure.detail);
    const completed = result.checks.every((check) => check.passed);
    const aggregate = result.metrics.find((metric) => metric.name === "Aggregate fixed calls");
    const samples = result.metrics.filter((metric) => metric.name !== "Aggregate fixed calls" && !metric.name.startsWith("Deployment"));
    if (completed && (!aggregate || samples.length !== 13 || aggregate.baseline !== samples.reduce((sum, metric) => sum + metric.baseline, 0) || aggregate.candidate !== samples.reduce((sum, metric) => sum + metric.candidate, 0) || aggregate.improvementPct < threshold || aggregate.candidate >= aggregate.baseline || result.metrics.some((metric) => metric.candidate > metric.baseline))) throw new Error("Incomplete or inconsistent passing benchmark evidence");
    result.outcome = completed ? "passed" : "failed";
    result.reason = completed ? "Every committed reference check passed" : "Completed verification found a failed acceptance check";
  } catch (error) {
    if (error instanceof RunnerProcessError) {
      result.resources.outputBytes = error.outputBytes;
      if (error.stdout) result.logs.push(error.stdout);
      if (error.stderr) result.logs.push(error.stderr);
    }
    result.outcome = "inconclusive"; result.reason = safe(error); result.logs.push(canonicalJson({ event: "runner-error", message: result.reason }));
  } finally {
    if (mode === "container") {
      try { await runBoundedProcess("docker", ["rm", "--force", containerName], process.cwd(), "", 5000); } catch { /* Container may already have been removed by --rm. */ }
    }
    if (stage) await rm(stage, { recursive: true, force: true });
    result.resources.elapsedMs = Math.round(performance.now() - started);
  }
  return result;
}
