/** Deployment profile of the execution sandbox. Read from the environment only; no I/O, safe to import in the web process. */
export interface SandboxProfile { runtime: "docker"; image: string;
  /** Named images in which a repository's own commands can run, each pinned by digest. */
  environments?: Record<string, string> }

/** Resource limits every sandboxed run uses (see ISOLATION_FLAGS in sandbox.ts). Manifest schema 3 commits them, so exceeding one is the submission's own result. */
export const SANDBOX_LIMITS = { memoryMiB: 384, heapMiB: 192, cpus: 1, pids: 64, openFiles: 128, workMiB: 32, outputKiB: 64 } as const;

/** Limits of checks that run a repository's own commands (launcher.ts). Manifest schema 5 commits them. The two directories count as memory. */
export const CHECK_LIMITS = { memoryMiB: 2048, cpus: 2, pids: 512, openFiles: 4096, workMiB: 1024, tmpMiB: 512, outputKiB: 1024 } as const;
/** The largest repository, with its dependencies, that fits the working directory and leaves room to build. */
export const CHECK_TREE_BYTES = 512 * 1024 * 1024;

const PINNED_IMAGE = /^[a-z0-9][a-z0-9._\/-]{0,200}@sha256:[a-f0-9]{64}$/;

/**
 * Returns the sandbox profile, null when execution adapters are disabled, or throws when the configuration is
 * present but invalid (a misconfiguration must not silently disable or weaken isolation).
 */
export function sandboxProfile(env: Record<string, string | undefined> = process.env): SandboxProfile | null {
  const runtime = env.VECTOR_VERIFICATION_SANDBOX;
  if (!runtime || runtime === "none") return null;
  if (runtime !== "docker") throw new Error("VECTOR_VERIFICATION_SANDBOX must be docker or none.");
  const image = env.VECTOR_SANDBOX_IMAGE ?? "";
  if (!PINNED_IMAGE.test(image)) throw new Error("VECTOR_SANDBOX_IMAGE must be an image pinned by sha256 digest.");
  return { runtime, image, environments: { node: image, ...checkEnvironments(env.VECTOR_CHECK_ENVIRONMENTS) } };
}

/** `VECTOR_CHECK_ENVIRONMENTS`: a comma-separated list of `name=image@sha256:digest`. The sandbox image is always offered as `node`. */
export function checkEnvironments(value: string | undefined): Record<string, string> {
  const offered: Record<string, string> = {};
  for (const item of (value ?? "").split(",").map(part => part.trim()).filter(Boolean)) {
    const [, name, image] = /^([a-z][a-z0-9.-]{0,39})=(.+)$/.exec(item) ?? [];
    if (!name || !PINNED_IMAGE.test(image)) throw new Error("VECTOR_CHECK_ENVIRONMENTS must list name=image@sha256:digest, separated by commas.");
    if (Object.hasOwn(offered, name)) throw new Error(`VECTOR_CHECK_ENVIRONMENTS names ${name} twice.`);
    offered[name] = image;
  }
  return offered;
}

/** Environments that repository checks can name in this deployment. */
export function checkEnvironmentNames(env: Record<string, string | undefined> = process.env) {
  try { return Object.keys(sandboxProfile(env)?.environments ?? {}); } catch { return []; }
}

export function sandboxConfigured(env: Record<string, string | undefined> = process.env) {
  try { return sandboxProfile(env) !== null; } catch { return false; }
}
