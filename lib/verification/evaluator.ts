/**
 * Identity of the evaluator package: the code that turns committed criteria, committed materials and submitted
 * bytes into verification results. Agreements from manifest schema 3 commit this identity, and the verifier
 * worker refuses to evaluate when its own code differs (an environment defect, never a participant failure).
 *
 * The digest covers every file whose behaviour can change a result. `evaluator-package.json` holds the digest
 * the web process seals into new manifests; `tests/unit/evaluator-package.test.ts` fails when it is stale, and
 * `node scripts/evaluator-digest.mjs --write` regenerates it. Changing any listed file is a new evaluator
 * version: bump EVALUATOR_VERSION when the change can alter a result.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonicalJson } from "../platform/canonical.ts";
import committed from "./evaluator-package.json" with { type: "json" };

export const EVALUATOR_ID = "vector-evaluators";
export const EVALUATOR_VERSION = "1.4.0";
/** Repository-relative files of the evaluator package, in a fixed order. */
export const EVALUATOR_FILES = [
  "lib/platform/canonical.ts",
  "lib/sandbox/docker.ts",
  "lib/sandbox/protocol.ts",
  "lib/verification/adapters.ts",
  "lib/verification/csv.ts",
  "lib/verification/engine.ts",
  "lib/verification/json-schema.ts",
  "lib/verification/launcher.ts",
  "lib/verification/methods.ts",
  "lib/verification/patch.ts",
  "lib/verification/profile.ts",
  "lib/verification/repository.ts",
  "lib/verification/sandbox-harness.mjs",
  "lib/verification/sandbox-reporter.mjs",
  "lib/verification/sandbox-runner.mjs",
  "lib/verification/sandbox.ts",
  "lib/work/snapshot.ts",
  "lib/work/tar.ts",
  "worker/competitive-evaluate.ts",
] as const;

export interface EvaluatorIdentity { id: string; version: string; digest: string }

/** The identity sealed into new manifests (from the generated package file; no file I/O in the web process). */
export function committedEvaluator(): EvaluatorIdentity {
  return { id: committed.id, version: committed.version, digest: committed.digest };
}

export type MeasuredEvaluator = EvaluatorIdentity & { files: { path: string; sha256: string }[] };

/** Reads every evaluator file exactly once and measures those bytes. */
function readEvaluator(root: string) {
  const contents = EVALUATOR_FILES.map(path => ({ path, bytes: readFileSync(resolve(root, path)) }));
  const files = contents.map(({ path, bytes }) => ({ path, sha256: createHash("sha256").update(bytes).digest("hex") }));
  const digest = createHash("sha256").update(canonicalJson({ id: EVALUATOR_ID, version: EVALUATOR_VERSION, files })).digest("hex");
  return { identity: { id: EVALUATOR_ID, version: EVALUATOR_VERSION, digest, files } as MeasuredEvaluator, contents };
}

/** Computes the identity of the evaluator code on disk. Used by the worker and the replay tool, never by the web process. */
export function liveEvaluator(root = process.cwd()): MeasuredEvaluator {
  return readEvaluator(root).identity;
}

/**
 * A private, read-only copy of the measured evaluator files. Code that runs from it (the bounded evaluator process,
 * the sandbox entry files) is exactly the code whose digest was measured, whatever happens to the source tree
 * between measuring and running.
 */
export interface EvaluatorSnapshot { identity: MeasuredEvaluator; directory: string; path(relative: (typeof EVALUATOR_FILES)[number]): string; dispose(): Promise<void> }

/**
 * Copies the measured bytes into a new directory under `base` (VECTOR_EVALUATOR_SNAPSHOT_DIR, else the system temp
 * directory). When the worker runs in a container and starts sandboxes through the host's Docker daemon, `base`
 * must be a host directory mounted at the same path, because the daemon resolves bind-mount sources on the host.
 */
export async function snapshotEvaluator(root = process.cwd(), base = process.env.VECTOR_EVALUATOR_SNAPSHOT_DIR || tmpdir()): Promise<EvaluatorSnapshot> {
  const { identity, contents } = readEvaluator(root);
  const directory = await mkdtemp(join(base, "vector-evaluator-"));
  try {
    // ESM for the .ts and .mjs files, as in the repository.
    await writeFile(join(directory, "package.json"), '{"type":"module"}\n', { mode: 0o444 });
    for (const { path, bytes } of contents) {
      const target = join(directory, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o755 });
      // World-readable so the sandbox's unprivileged user can read the mounted entry files; never writable.
      await writeFile(target, bytes, { mode: 0o444 });
    }
    await chmod(directory, 0o755);
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return { identity, directory, path: relative => join(directory, relative), dispose: () => rm(directory, { recursive: true, force: true }) };
}

/** Evaluator files that run inside the worker process itself (loaded once at start), as opposed to per-attempt copies. */
export const IN_PROCESS_FILES = EVALUATOR_FILES.filter(path => !path.endsWith(".mjs") && path !== "worker/competitive-evaluate.ts");

/** In-process files whose measured bytes differ from the bytes measured when the worker loaded its code. */
export function changedSinceLoad(loaded: MeasuredEvaluator, measured: MeasuredEvaluator) {
  const before = new Map(loaded.files.map(item => [item.path, item.sha256]));
  return IN_PROCESS_FILES.filter(path => measured.files.find(item => item.path === path)?.sha256 !== before.get(path));
}

/** Digest of one criterion's committed configuration (absent configuration is null). */
export function configDigest(config: unknown) {
  return createHash("sha256").update(canonicalJson(config ?? null)).digest("hex");
}
