/**
 * One report of the competitive configuration, so a misconfigured deployment fails at startup rather than on the first
 * request that happens to read a setting. Values are never echoed: only variable names and what is wrong with them.
 */
import { rateLimits } from "./admission.ts";
import { jobSettings } from "./jobs.ts";
import { confirmationDepth } from "./policies.ts";
import { scanSettings } from "./reconcile.ts";
import { tokenDisplay } from "./status.ts";
import { settlementProfile } from "./validation.ts";
import { sandboxProfile } from "../verification/profile.ts";

export function configurationReport(env: Record<string, string | undefined> = process.env) {
  const problems: string[] = [];
  const notes: string[] = [];
  const check = (name: string, run: () => unknown) => {
    try { return run(); } catch (error) { problems.push(`${name}: ${(error as Error).message}`); return undefined; }
  };
  if (!env.DATABASE_URL) problems.push("DATABASE_URL: required for competitive storage.");
  const profile = check("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", () => settlementProfile(env.VECTOR_COMPETITIVE_SETTLEMENT_PROFILE));
  if (profile === null) notes.push("No settlement profile: drafts can be saved but not committed.");
  if (env.VECTOR_COMPETITIVE_RPC_URL) {
    check("VECTOR_COMPETITIVE_RPC_URL", () => {
      const url = new URL(env.VECTOR_COMPETITIVE_RPC_URL!);
      const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
      if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && local))) throw new Error("must be an https URL, or http on loopback.");
      if ((profile as { chainId?: number } | null | undefined)?.chainId === 31337 && !local) throw new Error("must be a loopback URL for the local chain profile.");
    });
  } else notes.push("No chain RPC: funding, discovery and settlement report the chain as unavailable.");
  check("VECTOR_COMPETITIVE_RATE_LIMITS", rateLimits);
  check("VECTOR_COMPETITIVE_TOKEN_DISPLAY", () => tokenDisplay(env.VECTOR_COMPETITIVE_TOKEN_DISPLAY));
  check("VECTOR_COMPETITIVE_SCAN_RANGE / SCAN_LOOKBACK", () => scanSettings(env));
  check("VECTOR_VERIFICATION_LEASE_SECONDS / RETRY_BASE_MS", jobSettings);
  if (profile) check("VECTOR_COMPETITIVE_CONFIRMATIONS", () => confirmationDepth(profile as { id: string; version: number; chainId: number }, env));
  for (const name of ["VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK", "VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS"]) {
    if (env[name]) problems.push(`${name}: no longer supported. Reservation limits are set per task in the agreement (participation).`);
  }
  const sandbox = check("VECTOR_VERIFICATION_SANDBOX / VECTOR_SANDBOX_IMAGE", () => sandboxProfile(env));
  if (sandbox === null) notes.push("No execution sandbox: criteria that run submitted code (node-test@1) cannot be committed.");
  return { ok: problems.length === 0, problems, notes };
}
