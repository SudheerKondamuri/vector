import { keccak256, toBytes } from "viem";
import { PilotError } from "../pilot-server/errors.ts";
import { signUpTerms } from "../platform/request.ts";
import { localInboxUrl } from "../production/local-inbox.ts";
import { canonicalJson, sha256 } from "./canonical.ts";
import type { VectorConfig, VectorState, VectorTask, VectorPhase, VectorRole } from "./types.ts";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const MAX_REPLAY_COMPARISONS = 100;
export const emptyVectorState = (): VectorState => ({ version: 1, profiles: [], tasks: [], events: [], walletChallenges: [], idempotency: [] });
export const hexHash = (value: unknown) => `0x${sha256(canonicalJson(value))}`;
export const criterionHash = (id: string) => keccak256(toBytes(id));
export const textHash = (text: string) => keccak256(toBytes(text));

export function applicationOrigin(value: string): URL {
  let parsed: URL;
  try { parsed = new URL(value); }
  catch { throw new PilotError(503, "VECTOR_APP_ORIGIN must be a canonical HTTP(S) origin."); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== value || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new PilotError(503, "VECTOR_APP_ORIGIN must be an origin without credentials, path, query or fragment.");
  return parsed;
}

function publicRpcUrl(chainId: number): string {
  const value = process.env.VECTOR_PUBLIC_RPC_URL || (chainId === 31337 ? "http://127.0.0.1:8545" : "https://sepolia.base.org");
  let parsed: URL;
  try { parsed = new URL(value); }
  catch { throw new PilotError(503, "VECTOR_PUBLIC_RPC_URL must be a public HTTP(S) endpoint."); }
  const localHttp = chainId === 31337 && parsed.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if ((!localHttp && parsed.protocol !== "https:") || parsed.username || parsed.password || parsed.search || parsed.hash || /[\u0000-\u0020\u007f]/.test(value)) throw new PilotError(503, "VECTOR_PUBLIC_RPC_URL must use HTTPS (or local-chain loopback HTTP) without credentials, query or fragment.");
  // VECTOR_RPC_URL belongs to the server and must never be copied into this object.
  return value;
}

export function vectorConfig(): VectorConfig {
  const chainId = Number(process.env.VECTOR_CHAIN_ID || 31337);
  if (![31337, 84532].includes(chainId)) throw new PilotError(503, "Only local chain 31337 and Base Sepolia 84532 are supported.");
  const contractAddress = process.env.VECTOR_ESCROW_ADDRESS || "";
  const tokenAddress = process.env.VECTOR_TOKEN_ADDRESS || "";
  const imageDigest = process.env.VECTOR_VERIFIER_IMAGE || "development-reference";
  const runnerMode = imageDigest === "development-reference" ? "development-reference" : "container";
  if (runnerMode === "container" && !/^(?:[a-zA-Z0-9./:_-]+@)?sha256:[a-f0-9]{64}$/.test(imageDigest)) throw new PilotError(503, "VECTOR_VERIFIER_IMAGE must be an immutable sha256 image digest.");
  if (process.env.VECTOR_APP_ORIGIN) applicationOrigin(process.env.VECTOR_APP_ORIGIN);
  const policyUnitSeconds = Number(process.env.VECTOR_POLICY_UNIT_SECONDS || 3600);
  if (!Number.isInteger(policyUnitSeconds) || policyUnitSeconds < 1 || policyUnitSeconds > 3600 || (chainId === 84532 && policyUnitSeconds !== 3600)) throw new PilotError(503, "The configured deadline policy is invalid.");
  if (process.env.NODE_ENV === "production" && process.env.VECTOR_E2E_MODE !== "true" && runnerMode !== "container") throw new PilotError(503, "Production requires a digest-pinned VECTOR_VERIFIER_IMAGE.");
  const confirmations = Number(process.env.VECTOR_CONFIRMATIONS || (chainId === 31337 ? 1 : 3));
  if (!Number.isInteger(confirmations) || confirmations < 1 || confirmations > 100) throw new PilotError(503, "Confirmation policy is invalid.");
  return { chainId, chainName: chainId === 31337 ? "Local Anvil" : "Base Sepolia", contractAddress, tokenAddress,
    rpcUrl: publicRpcUrl(chainId),
    explorerUrl: chainId === 84532 ? "https://sepolia.basescan.org" : "", confirmations,
    configured: [contractAddress, tokenAddress].every(value => /^0x[a-fA-F0-9]{40}$/.test(value) && value.toLowerCase() !== ZERO_ADDRESS),
    tokenDecimals: 6, tokenSymbol: chainId === 31337 ? "Test USDC" : "USDC", runnerMode, imageDigest, policyUnitSeconds,
    inviteOnly: signUpTerms() === "invitation",
    ...(localInboxUrl() ? { localInboxUrl: localInboxUrl() } : {}) };
}

export function taskRole(task: VectorTask, userId: string): VectorRole | null {
  if (task.ownerId === userId) return "sponsor";
  if (task.agentId === userId) return "agent";
  if (task.primaryReviewerId === userId) return "primary";
  if (task.backupReviewerId === userId) return "backup";
  return null;
}
/** A confirmed chain clock may advance beyond the server clock on local networks. */
export function taskTime(task: VectorTask, now = Date.now()): number {
  const confirmed = task.chain?.timestamp ? Date.parse(task.chain.timestamp) : 0;
  return Math.max(now, Number.isFinite(confirmed) ? confirmed : 0);
}
export function taskPhase(task: VectorTask, now = Date.now()): VectorPhase {
  if (["released", "refunded", "unresolved_timeout"].includes(task.status)) return "terminal";
  if (task.status === "draft") return "draft";
  now = taskTime(task, now);
  const deadlines = task.manifest.deadlines;
  for (const key of ["submission", "verification", "proposal", "challenge", "primary", "backup"] as const) if (now < Date.parse(deadlines[key])) return key;
  return "timeout";
}

export function validateVectorState(value: unknown): asserts value is VectorState {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid protocol state");
  const state = value as VectorState;
  if (state.version !== 1 || ![state.profiles, state.tasks, state.events, state.walletChallenges, state.idempotency].every(Array.isArray)) throw new Error("Invalid protocol collections");
  if (state.tasks.length > 10000 || state.events.length > 100000) throw new Error("Protocol state limit exceeded");
  for (const task of state.tasks) {
    if (!task.id || task.manifest.taskId !== task.id || task.manifestHash !== hexHash(task.manifest)) throw new Error("Task commitment mismatch");
    const deadlines = ["submission", "verification", "proposal", "challenge", "primary", "backup"].map(key => Date.parse(task.manifest.deadlines[key as keyof typeof task.manifest.deadlines]));
    if (!deadlines.every(Number.isFinite) || deadlines.some((n, i) => i > 0 && n <= deadlines[i - 1])) throw new Error("Invalid task deadlines");
    if (!Array.isArray(task.consents) || !Array.isArray(task.transactions) || !Array.isArray(task.challenges) || !Array.isArray(task.reviews)) throw new Error("Invalid task records");
    const disclosure = (value: unknown) => value === undefined || (typeof value === "string" && Boolean(value.trim()) && value.length <= 1500 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value));
    for (const reviewer of [task.manifest.reviewers.primary, task.manifest.reviewers.backup]) if (!disclosure(reviewer.conflictStatement)) throw new Error("Invalid committed reviewer disclosure");
    for (const consent of task.consents) {
      if (!disclosure(consent.conflictStatement)) throw new Error("Invalid consent disclosure");
      const assignment = consent.userId === task.primaryReviewerId ? task.manifest.reviewers.primary : consent.userId === task.backupReviewerId ? task.manifest.reviewers.backup : undefined;
      if (assignment?.conflictStatement !== undefined && consent.conflictStatement !== undefined && assignment.conflictStatement !== consent.conflictStatement) throw new Error("Consent differs from the committed reviewer disclosure");
    }
    if (task.submission && (sha256(task.submission.patch) !== task.submission.artifactHash || task.submission.taskId !== task.id || task.submission.agentId !== task.agentId)) throw new Error("Artifact commitment mismatch");
    if (task.replayComparisons !== undefined) {
      if (!Array.isArray(task.replayComparisons) || task.replayComparisons.length > MAX_REPLAY_COMPARISONS) throw new Error("Invalid replay comparison collection");
      const ids = new Set<string>(); const identities = new Set<string>();
      for (const record of task.replayComparisons) {
        if (!record || typeof record !== "object" || Array.isArray(record)
          || typeof record.id !== "string" || !record.id || ids.has(record.id)
          || !task.submission?.evidenceRoot || record.submissionId !== task.submission.id || record.evidenceRoot !== task.submission.evidenceRoot
          || typeof record.actorId !== "string" || !taskRole(task, record.actorId) || typeof record.actorName !== "string" || !record.actorName || record.actorName.length > 200
          || typeof record.at !== "string" || !Number.isFinite(Date.parse(record.at))
          || typeof record.resultDigest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(record.resultDigest)
          || !["matching", "input-policy-mismatch", "missing-material", "environment-mismatch", "check-disagreement", "inconclusive"].includes(record.diagnosis)
          || typeof record.matches !== "boolean" || record.matches !== (record.diagnosis === "matching")
          || !Array.isArray(record.differences) || record.differences.length > 8 || record.differences.some(item => typeof item !== "string" || item.length > 200)
          || (record.matches ? record.differences.length !== 0 : record.differences.length === 0)
          || !["passed", "failed", "inconclusive"].includes(record.outcome) || record.source !== "participant-import") throw new Error("Invalid replay comparison record");
        const identity = `${record.actorId}:${record.evidenceRoot}:${record.resultDigest}`;
        if (identities.has(identity)) throw new Error("Duplicate replay comparison record");
        ids.add(record.id); identities.add(identity);
      }
    }
  }
  if (new Set(state.tasks.map(task => task.id)).size !== state.tasks.length || new Set(state.profiles.map(profile => profile.userId)).size !== state.profiles.length) throw new Error("Duplicate protocol records");
}

export function inputObject(value: unknown, allowed?: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PilotError(400, "Provide a JSON object.");
  const input = value as Record<string, unknown>;
  if (allowed && Object.keys(input).some(key => !allowed.includes(key))) throw new PilotError(400, "The request contains unsupported fields.");
  return input;
}
export function requiredText(value: unknown, label: string, max = 4000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new PilotError(400, `${label} is required (up to ${max} characters).`);
  return value.trim();
}
export function atomicAmount(value: unknown, zero = false): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,20})$/.test(value) || (!zero && BigInt(value) === BigInt(0))) throw new PilotError(400, "Amounts must be positive integer token units (six decimals for USDC).");
  return value;
}
