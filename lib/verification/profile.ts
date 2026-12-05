/** Deployment profile of the execution sandbox. Read from the environment only; no I/O, safe to import in the web process. */
export interface SandboxProfile { runtime: "docker"; image: string }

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
  return { runtime, image };
}

export function sandboxConfigured(env: Record<string, string | undefined> = process.env) {
  try { return sandboxProfile(env) !== null; } catch { return false; }
}
