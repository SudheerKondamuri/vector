/**
 * One report of the competitive configuration, so a misconfigured deployment fails at startup rather than on the first
 * request that happens to read a setting. Values are never echoed: only variable names and what is wrong with them.
 */
import { rateLimits } from "./admission.ts";
import { jobSettings } from "./jobs.ts";
import { confirmationDepth, localChainHost, rpcProblem } from "./policies.ts";
import { scanSettings } from "./reconcile.ts";
import { publicRpc } from "./network.ts";
import { tokenDisplay } from "./status.ts";
import { settlementProfile } from "./validation.ts";
import { sandboxProfile } from "../verification/profile.ts";
import { publicBrowsing, signUpTerms, trustedProxyHops } from "../platform/request.ts";
import { storeFromEnv } from "../storage/store.ts";
import { storageLimits } from "../storage/uploads.ts";

export function configurationReport(env: Record<string, string | undefined> = process.env) {
  const problems: string[] = [];
  const notes: string[] = [];
  const check = (name: string, run: () => unknown) => {
    try { return run(); } catch (error) { problems.push(`${name}: ${(error as Error).message}`); return undefined; }
  };
  if (!env.DATABASE_URL) problems.push("DATABASE_URL: required for competitive storage.");
  if (env.NODE_ENV === "production" && (env.SESSION_SECRET?.length ?? 0) < 32) problems.push("SESSION_SECRET: needs at least 32 random characters. It protects queued emails, whose links sign people in.");
  if (env.VECTOR_APP_ORIGIN) check("VECTOR_APP_ORIGIN", () => {
    const { origin, protocol, hostname } = new URL(env.VECTOR_APP_ORIGIN!);
    if (origin !== env.VECTOR_APP_ORIGIN) throw new Error("must be an origin such as https://vector.example.com, without a path or a final slash.");
    if (protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) throw new Error("must use https, except on this machine.");
  });
  const profile = check("VECTOR_COMPETITIVE_SETTLEMENT_PROFILE", () => settlementProfile(env.VECTOR_COMPETITIVE_SETTLEMENT_PROFILE));
  if (profile === null) notes.push("No settlement profile: drafts can be saved but not committed.");
  else if (profile && !(profile as { attestor: string | null }).attestor) notes.push("The settlement profile names no attestor: every task needs two reviewers, and an outcome needs a reviewer's or the sponsor's signature.");
  if (env.VECTOR_COMPETITIVE_RPC_URL) {
    check("VECTOR_COMPETITIVE_RPC_URL", () => {
      const problem = rpcProblem(new URL(env.VECTOR_COMPETITIVE_RPC_URL!), (profile as { chainId?: number } | null | undefined)?.chainId, env);
      if (problem) throw new Error(problem);
    });
  } else notes.push("No chain RPC: funding, discovery and settlement report the chain as unavailable.");
  check("VECTOR_LOCAL_CHAIN_HOST", () => localChainHost(env));
  const chainId = (profile as { chainId?: number } | null | undefined)?.chainId;
  if (chainId && check("VECTOR_PUBLIC_RPC_URL", () => publicRpc(chainId, env)) === null) notes.push("VECTOR_PUBLIC_RPC_URL is not set: people have to add this chain to their wallets by hand.");
  check("VECTOR_COMPETITIVE_RATE_LIMITS", rateLimits);
  if (check("VECTOR_PUBLIC_BROWSING", () => publicBrowsing(env))) notes.push("Open tasks can be read without an account.");
  const signUp = check("VECTOR_SIGN_UP", () => signUpTerms(env));
  if (signUp === "open" && env.NODE_ENV === "production") {
    if (env.EMAIL_PROVIDER !== "smtp") problems.push("VECTOR_SIGN_UP: open sign-up needs EMAIL_PROVIDER=smtp, because every new account has to confirm its address.");
    if (!check("VECTOR_TRUSTED_PROXY_HOPS", () => trustedProxyHops(env))) problems.push("VECTOR_SIGN_UP: open sign-up needs VECTOR_TRUSTED_PROXY_HOPS, because it is limited per address.");
    notes.push("Anybody can create an account.");
  }
  check("VECTOR_COMPETITIVE_TOKEN_DISPLAY", () => tokenDisplay(env.VECTOR_COMPETITIVE_TOKEN_DISPLAY));
  check("VECTOR_COMPETITIVE_SCAN_RANGE / SCAN_LOOKBACK", () => scanSettings(env));
  check("VECTOR_VERIFICATION_LEASE_SECONDS / RETRY_BASE_MS", jobSettings);
  if (profile) check("VECTOR_COMPETITIVE_CONFIRMATIONS", () => confirmationDepth(profile as { id: string; version: number; chainId: number }, env));
  for (const name of ["VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK", "VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS"]) {
    if (env[name]) problems.push(`${name}: no longer supported. Reservation limits are set per task in the agreement (participation).`);
  }
  const sandbox = check("VECTOR_VERIFICATION_SANDBOX / VECTOR_SANDBOX_IMAGE / VECTOR_CHECK_ENVIRONMENTS", () => sandboxProfile(env));
  if (sandbox === null) notes.push("No execution sandbox: criteria that run submitted code or commands cannot be committed.");
  else if (sandbox) notes.push(`Environments for repository checks: ${Object.keys((sandbox as { environments?: object }).environments ?? {}).join(", ")}.`);
  if (sandbox) notes.push(env.VECTOR_SANDBOX_SOCKET ? `Sandboxes come from the service at ${env.VECTOR_SANDBOX_SOCKET}.` : "Sandboxes are containers this worker starts itself, which needs the Docker daemon. Set VECTOR_SANDBOX_SOCKET to use the sandbox service instead.");
  const store = check("VECTOR_OBJECT_STORE_DIR / VECTOR_S3_*", () => storeFromEnv(env));
  if (store === null) notes.push("No file storage: repositories, large files and change sets cannot be uploaded.");
  check("VECTOR_MAX_UPLOAD_MIB / VECTOR_ACCOUNT_STORAGE_MIB", () => storageLimits(env));
  return { ok: problems.length === 0, problems, notes, sandbox: Boolean(sandbox) };
}
