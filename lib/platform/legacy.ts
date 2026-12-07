/**
 * Legacy surfaces (the pilot task/escrow API and the Vector policy prototype) are retired, not deleted. Their records stay
 * readable, but every write that could create, fund, judge or settle work outside the competitive guarantees is refused
 * with 410 unless an operator explicitly re-enables them for a historical test environment.
 */
import { PilotError } from "./errors.ts";

export function legacyWritesEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.VECTOR_LEGACY_WRITES === "enabled" && env.NODE_ENV !== "production";
}

/** Pilot domain writes. Account, session, credential, reviewer-grant and profile endpoints are not legacy and stay open. */
export function isLegacyPilotWrite(method: string, parts: string[]) {
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return false;
  return ["tasks", "escrows", "submissions", "challenges"].includes(parts[0]);
}

export function refuseLegacyWrite(surface: "pilot" | "prototype"): never {
  throw new PilotError(410, surface === "pilot"
    ? "The legacy pilot API is read-only. Create and run work as a competitive task in Workspace (API: /api/marketplace/v2)."
    : "The Vector policy prototype is retired and read-only. Use competitive tasks in Workspace (API: /api/marketplace/v2).", undefined, undefined, "legacy-retired");
}
