import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAddress, verifyMessage, type Hex } from "viem";
import { getPilotStore, type PilotState } from "../pilot-server/store.ts";
import { requireUser } from "../pilot-server/auth.ts";
import { hasReviewerGrant, requireMarketplace } from "../pilot-server/marketplace-access.ts";
import { requireTaskReviewer } from "./reviewer.ts";
import { PilotError } from "../pilot-server/errors.ts";
import { validatePatch } from "../pilot-verifier/patch.ts";
import { canonicalJson, sha256 } from "./canonical.ts";
import { referenceMetadata, RUNNER_LIMITS } from "./runner.ts";
import { compareEvidence, parseRunResult } from "./evidence.ts";
import { atomicAmount, criterionHash, emptyVectorState, hexHash, inputObject, MAX_REPLAY_COMPARISONS, requiredText, taskPhase, taskRole, taskTime, vectorConfig, ZERO_ADDRESS } from "./model.ts";
import type { MarketplaceScope } from "../marketplace-access.ts";
import type { PilotUser } from "../pilot-types.ts";
import type { VectorEvent, VectorManifest, VectorProfile, VectorReplayComparison, VectorRole, VectorState, VectorTask, VectorTaskDetail, VectorTaskHistory } from "./types.ts";

export function protocol(state: PilotState): VectorState { return state.vector ??= emptyVectorState(); }
export function event(state: PilotState, task: VectorTask, actor: Pick<PilotUser, "id" | "name">, type: string, message: string, txHash?: string, confirmation?: Pick<VectorEvent, "blockNumber" | "blockHash" | "transactionStatus">): void {
  protocol(state).events.push({ id: randomUUID(), taskId: task.id, actorId: actor.id, actorName: actor.name, type, message, at: new Date().toISOString(), ...(txHash ? { txHash } : {}), ...confirmation });
  task.updatedAt = new Date().toISOString();
}
export function accessibleTask(state: PilotState, id: string, userId: string): VectorTask {
  const task = protocol(state).tasks.find(item => item.id === id);
  if (!task || !taskRole(task, userId)) throw new PilotError(404, "Task not found.");
  return task;
}
export function participantTask(state: PilotState, id: string, token: string | undefined, scope: MarketplaceScope) {
  const principal = requireMarketplace(state, token, scope);
  const task = accessibleTask(state, id, principal.user.id);
  if (principal.credential && (task.agentId !== principal.user.id || task.status === "draft")) {
    throw new PilotError(404, "Task not found.");
  }
  return { ...principal, task };
}

export async function listAccessibleTasks(token?: string) {
  const state = await getPilotStore().read();
  const { user, credential } = requireMarketplace(state, token, "tasks:read");
  const tasks = protocol(state).tasks.filter(task => credential
    ? task.agentId === user.id && task.status !== "draft"
    : taskRole(task, user.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { tasks };
}

export function limit(state: PilotState, userId: string, operation: string, maximum = 60, windowMs = 60_000): void {
  const key = sha256(`vector:${operation}:${userId}`);
  const now = Date.now();
  state.attempts = state.attempts.filter(entry => Date.parse(entry.resetAt) > now);
  let entry = state.attempts.find(item => item.key === key);
  if (!entry) { entry = { key, count: 0, resetAt: new Date(now + windowMs).toISOString() }; state.attempts.push(entry); }
  if (entry.count >= maximum) throw new PilotError(429, "Too many requests. Try again after the current rate-limit window.", undefined, Math.ceil((Date.parse(entry.resetAt) - now) / 1000));
  entry.count++;
}
export async function bootstrap(token?: string) {
  const state = await getPilotStore().read(); const user = requireUser(state, token); const data = protocol(state);
  const tasks = data.tasks.filter(task => taskRole(task, user.id)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const ids = new Set(tasks.map(task => task.id));
  return { user: { ...user, isAdmin: state.users.find(item => item.id === user.id)?.role === "admin" }, profile: data.profiles.find(p => p.userId === user.id) ?? null, config: vectorConfig(),
    reviewers: data.profiles.filter(p => p.role === "reviewer" && hasReviewerGrant(state, p.userId)), agents: data.profiles.filter(p => p.role === "agent"),
    tasks, events: data.events.filter(item => ids.has(item.taskId)).slice(-200).reverse() };
}
export async function getTask(id: string, token?: string): Promise<VectorTaskDetail> {
  const state = await getPilotStore().read();
  const { user, task } = participantTask(state, id, token, "tasks:read");
  return { task, role: taskRole(task, user.id)!, phase: taskPhase(task), events: protocol(state).events.filter(e => e.taskId === id).slice(-200).reverse(), config: vectorConfig() };
}
/** Full export is separate from the bounded activity feed and never changes the evidence commitment. */
export async function taskHistory(id: string, token?: string): Promise<VectorTaskHistory> {
  const state = await getPilotStore().read(); const user = requireUser(state, token);
  const task = accessibleTask(state, id, user.id);
  const assignments: { userId: string; role: VectorRole; walletAddress: string }[] = [
    { userId: task.ownerId, role: "sponsor", walletAddress: task.manifest.sponsor.address },
    { userId: task.agentId, role: "agent", walletAddress: task.manifest.agent.address },
    { userId: task.primaryReviewerId, role: "primary", walletAddress: task.manifest.reviewers.primary.address },
    { userId: task.backupReviewerId, role: "backup", walletAddress: task.manifest.reviewers.backup.address },
  ];
  const events = protocol(state).events.filter(item => item.taskId === id);
  return {
    schemaVersion: 1, taskId: id, title: task.title, manifestHash: task.manifestHash, policyHash: task.policyHash,
    evidenceRoot: task.submission?.evidenceRoot ?? null, chain: task.chain ?? null, syncError: task.syncError ?? null,
    participants: assignments.map(assignment => ({ ...assignment, name: state.users.find(participant => participant.id === assignment.userId)?.name ?? assignment.role })),
    consents: task.consents, proposal: task.proposal ?? null, challenges: task.challenges, reviews: task.reviews,
    transactions: task.transactions, replayComparisons: task.replayComparisons ?? [], events, eventCount: events.length, complete: true,
  };
}
export async function walletChallenge(value: unknown, token?: string) {
  const input = inputObject(value, ["address"]); const address = requiredText(input.address, "Wallet address", 42);
  if (!isAddress(address) || address.toLowerCase() === ZERO_ADDRESS) throw new PilotError(400, "Provide a valid wallet address.");
  return getPilotStore().mutate(state => {
    const user = requireUser(state, token); limit(state, user.id, "wallet", 10);
    const data = protocol(state); const id = randomUUID(); const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    const origin = process.env.VECTOR_APP_ORIGIN || "http://127.0.0.1:3000";
    const message = `Vector wallet association\nOrigin: ${origin}\nAccount: ${user.id}\nWallet: ${address.toLowerCase()}\nNonce: ${id}\nExpires: ${expiresAt}\nThis signature links your wallet. It does not authorize payments.`;
    data.walletChallenges = data.walletChallenges.filter(item => Date.parse(item.expiresAt) > Date.now() && item.userId !== user.id);
    data.walletChallenges.push({ id, userId: user.id, address, message, expiresAt });
    return { id, message, expiresAt };
  });
}
export async function saveProfile(value: unknown, token?: string) {
  const input = inputObject(value, ["challengeId", "signature", "role", "conflictStatement"]);
  const signature = requiredText(input.signature, "Signature", 300);
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) throw new PilotError(400, "Provide a valid wallet signature.");
  if (!["sponsor", "agent", "reviewer"].includes(String(input.role))) throw new PilotError(400, "Choose sponsor, agent or reviewer.");
  const conflictStatement = requiredText(input.conflictStatement, "Affiliation and conflict statement", 1500);
  return getPilotStore().mutate(async state => {
    const user = requireUser(state, token); const data = protocol(state); limit(state, user.id, "profile", 10);
    const challenge = data.walletChallenges.find(item => item.id === input.challengeId && item.userId === user.id && Date.parse(item.expiresAt) > Date.now());
    if (!challenge || !await verifyMessage({ address: challenge.address as Hex, message: challenge.message, signature: signature as Hex })) throw new PilotError(400, "Wallet challenge expired or signature is invalid.");
    if (data.profiles.some(item => item.userId !== user.id && item.walletAddress.toLowerCase() === challenge.address.toLowerCase())) throw new PilotError(409, "This wallet is already linked to another account.");
    const current = data.profiles.find(item => item.userId === user.id);
    if (current && current.walletAddress.toLowerCase() !== challenge.address.toLowerCase() && data.tasks.some(t => taskRole(t, user.id) && !["released", "refunded", "unresolved_timeout"].includes(t.status))) throw new PilotError(409, "Your wallet is committed to an active task and cannot be changed.");
    if (input.role === "reviewer" && !hasReviewerGrant(state, user.id)) throw new PilotError(403, "Reviewer permission must be granted by a platform administrator.");
    const profile: VectorProfile = { userId: user.id, name: user.name, walletAddress: challenge.address.toLowerCase(), role: input.role as VectorProfile["role"], conflictStatement, updatedAt: new Date().toISOString() };
    data.profiles = [...data.profiles.filter(item => item.userId !== user.id), profile];
    data.walletChallenges = data.walletChallenges.filter(item => item.id !== challenge.id);
    return { profile };
  });
}
export async function createTask(value: unknown, token?: string) {
  const input = inputObject(value, ["title", "description", "deadline", "minImprovementPct", "rewardAtomic", "primaryFeeAtomic", "backupFeeAtomic", "agentId", "primaryReviewerId", "backupReviewerId"]);
  const title = requiredText(input.title, "Title", 160); const description = requiredText(input.description, "Description", 8000);
  const deadline = new Date(requiredText(input.deadline, "Submission deadline", 40));
  if (!Number.isFinite(deadline.valueOf()) || deadline.valueOf() <= Date.now() + 60_000 || deadline.valueOf() > Date.now() + 90 * 86400_000) throw new PilotError(400, "Choose a submission deadline between one minute and 90 days from now.");
  deadline.setMilliseconds(0);
  const improvement = input.minImprovementPct;
  if (typeof improvement !== "number" || !Number.isFinite(improvement) || improvement < 0 || improvement > 95) throw new PilotError(400, "Improvement must be a number from 0 to 95 percent.");
  const rewardAtomic = atomicAmount(input.rewardAtomic); const primaryFeeAtomic = atomicAmount(input.primaryFeeAtomic, true); const backupFeeAtomic = atomicAmount(input.backupFeeAtomic, true);
  const config = vectorConfig();
  if (!config.configured) throw new PilotError(503, "Configure the local or Base Sepolia policy escrow and token before creating a funded task.");
  const metadata = referenceMetadata(config.imageDigest);
  return getPilotStore().mutate(state => {
    const user = requireUser(state, token); const data = protocol(state); limit(state, user.id, "create-task", 10, 3600_000);
    const sponsor = data.profiles.find(p => p.userId === user.id && p.role === "sponsor");
    const agent = data.profiles.find(p => p.userId === input.agentId && p.role === "agent");
    const primary = data.profiles.find(p => p.userId === input.primaryReviewerId && p.role === "reviewer" && hasReviewerGrant(state, p.userId));
    const backup = data.profiles.find(p => p.userId === input.backupReviewerId && p.role === "reviewer" && hasReviewerGrant(state, p.userId));
    if (!sponsor || !agent || !primary || !backup) throw new PilotError(400, "Link your wallet and choose a registered agent and two reviewers.");
    if (new Set([user.id, agent.userId, primary.userId, backup.userId]).size !== 4) throw new PilotError(400, "Sponsor, agent, primary reviewer and backup must be separate accounts.");
    if (new Set([sponsor.walletAddress, agent.walletAddress, primary.walletAddress, backup.walletAddress].map(address => address.toLowerCase())).size !== 4) throw new PilotError(400, "Each task participant must use a distinct wallet.");
    const id = randomUUID(); const iso = new Date().toISOString();
    const at = (units: number) => new Date(deadline.valueOf() + units * config.policyUnitSeconds * 1000).toISOString();
    const manifest: VectorManifest = { schemaVersion: 1, taskId: id, title, description,
      sponsor: { id: user.id, address: sponsor.walletAddress }, agent: { id: agent.userId, address: agent.walletAddress },
      reviewers: { primary: { id: primary.userId, address: primary.walletAddress, feeAtomic: primaryFeeAtomic, conflictStatement: requiredText(primary.conflictStatement, "Primary reviewer conflict statement", 1500) }, backup: { id: backup.userId, address: backup.walletAddress, feeAtomic: backupFeeAtomic, conflictStatement: requiredText(backup.conflictStatement, "Backup reviewer conflict statement", 1500) } },
      acceptance: { minImprovementPct: improvement, criteria: [{ id: "checks", description: `Preserve the bundled function outputs and scope; every committed functional check passes and aggregate measured gas improves by at least ${improvement}% (strictly lower gas is required).` }] },
      inputs: { sourceSha256: metadata.sourceSha256, baseCommit: metadata.baseCommit, sourcePath: metadata.sourcePath },
      adapter: { id: metadata.id, sourceDigest: metadata.sourceDigest, imageDigest: metadata.imageDigest, dependencyDigest: metadata.dependencyDigest },
      environment: { architecture: metadata.architecture, seed: 0, locale: "C", timezone: "UTC", compiler: metadata.compiler },
      deadlines: { submission: at(0), verification: at(24), proposal: at(48), challenge: at(72), primary: at(120), backup: at(168) },
      settlement: { chainId: config.chainId, contractAddress: config.contractAddress, tokenAddress: config.tokenAddress, rewardAtomic },
      limits: { ...RUNNER_LIMITS, patchBytes: 100000 }, retention: { days: 90, terms: "Invited task participants may inspect and replay the artifact. Retain evidence for at least 90 days after terminal settlement. No model prompts or credentials may be uploaded." } };
    const task: VectorTask = { id, ownerId: user.id, agentId: agent.userId, primaryReviewerId: primary.userId, backupReviewerId: backup.userId, title, description,
      status: "draft", createdAt: iso, updatedAt: iso, manifest, manifestHash: hexHash(manifest),
      policyHash: hexHash({ reviewers: manifest.reviewers, deadlines: manifest.deadlines, acceptance: manifest.acceptance, settlement: manifest.settlement, timeout: "refund-unresolved", version: 1 }),
      taskHash: hexHash(id), criteriaRoot: criterionHash("checks"), consents: [], preflight: { status: "queued", attempts: 0 }, challenges: [], reviews: [], transactions: [] };
    data.tasks.push(task); event(state, task, user, "task.created", "Immutable task draft created; baseline preflight and reviewer consent required before funding.");
    return { task };
  });
}
export async function consentTask(id: string, value: unknown, token?: string) {
  const input = inputObject(value, ["manifestHash"]);
  return getPilotStore().mutate(state => {
    const user = requireUser(state, token); const task = accessibleTask(state, id, user.id);
    if (![task.primaryReviewerId, task.backupReviewerId].includes(user.id)) throw new PilotError(403, "Only the nominated reviewers can consent.");
    requireTaskReviewer(state, task, user.id, user.id === task.primaryReviewerId ? "primary" : "backup");
    if (task.status !== "draft" || input.manifestHash !== task.manifestHash) throw new PilotError(409, "Consent must match the unfunded task manifest.");
    if (!task.consents.some(c => c.userId === user.id)) {
      const assignment = user.id === task.primaryReviewerId ? task.manifest.reviewers.primary : task.manifest.reviewers.backup;
      // New manifests commit the disclosure before funding. Legacy tasks can
      // preserve the disclosure at consent without rewriting their funded terms.
      const conflictStatement = assignment.conflictStatement ?? protocol(state).profiles.find(profile => profile.userId === user.id)?.conflictStatement;
      task.consents.push({ userId: user.id, manifestHash: task.manifestHash, at: new Date().toISOString(), ...(conflictStatement !== undefined ? { conflictStatement } : {}) });
      event(state, task, user, "reviewer.consented", "Reviewer accepted the committed assignment and conflict policy.");
    }
    return { task };
  });
}
export async function createSubmission(id: string, value: unknown, key: string | null, token?: string) {
  const input = inputObject(value, ["patch", "method", "manifestHash"]);
  if (!key || !/^[a-zA-Z0-9_-]{8,120}$/.test(key)) throw new PilotError(400, "An Idempotency-Key of 8–120 letters, digits, underscores or hyphens is required.");
  const patch = typeof input.patch === "string" ? input.patch : "";
  if (!patch || Buffer.byteLength(patch) > 100000) throw new PilotError(400, "Upload a nonempty patch of at most 100,000 bytes.");
  const method = requiredText(input.method, "Method summary", 4000);
  try { validatePatch(patch, ["src/GasTarget.sol"]); } catch (e) { throw new PilotError(400, e instanceof Error ? e.message : "Invalid patch"); }
  return getPilotStore().mutate(state => {
    const { user, task } = participantTask(state, id, token, "submissions:write"); const data = protocol(state);
    if (user.id !== task.agentId) throw new PilotError(403, "Only the assigned agent can submit.");
    if (input.manifestHash !== task.manifestHash) throw new PilotError(409, "The submission must accept the exact task manifest.");
    const digest = sha256(canonicalJson({ id, patch, method, manifestHash: input.manifestHash }));
    const repeated = data.idempotency.find(item => item.userId === user.id && item.key === key);
    if (repeated) {
      if (repeated.digest !== digest) throw new PilotError(409, "This idempotency key was already used with different content.");
      return { submission: task.submission };
    }
    if (task.status !== "reserved" || !task.chain?.reserved || task.syncError) throw new PilotError(409, "Confirm the agent's on-chain reservation before uploading.");
    if (taskTime(task) >= Date.parse(task.manifest.deadlines.submission)) throw new PilotError(409, "The submission deadline has passed. Uploading a patch cannot extend the committed cutoff.");
    if (task.submission) throw new PilotError(409, "This task already has its final artifact.");
    limit(state, user.id, "submission", 10);
    const now = new Date().toISOString();
    task.submission = { id: randomUUID(), taskId: id, agentId: user.id, patch, artifactHash: sha256(patch), method, createdAt: now, runs: [], job: { status: "queued", attempts: 0, availableAt: now } };
    data.idempotency.push({ userId: user.id, key, digest, taskId: id, submissionId: task.submission.id });
    event(state, task, user, "artifact.uploaded", "Final artifact received and queued for verification; on-chain submission is still required before the cutoff.");
    return { submission: task.submission };
  });
}
export async function submissionDetail(id: string, token?: string) {
  const state = await getPilotStore().read();
  const { user, credential } = requireMarketplace(state, token, "submissions:read");
  const task = protocol(state).tasks.find(t => t.submission?.id === id && (credential ? t.agentId === user.id && t.status !== "draft" : taskRole(t, user.id)));
  if (!task?.submission) throw new PilotError(404, "Submission not found.");
  return { submission: task.submission, task };
}
export async function recordReplayComparison(id: string, value: unknown, token?: string) {
  const input = inputObject(value, ["replayed"]);
  return getPilotStore().mutate(state => {
    const user = requireUser(state, token);
    const task = protocol(state).tasks.find(item => item.submission?.id === id && taskRole(item, user.id));
    if (!task?.submission) throw new PilotError(404, "Submission not found.");
    const submission = task.submission; const original = submission.runs.at(-1);
    if (!original || !submission.bundle || !submission.evidenceRoot || submission.job.status !== "complete") throw new PilotError(409, "Final verification is not available yet.");
    limit(state, user.id, "replay-comparison", 30);
    const replayed = parseRunResult(input.replayed);
    const comparison = compareEvidence(original, replayed);
    const resultDigest = `sha256:${sha256(canonicalJson(replayed))}`;
    const records = task.replayComparisons ??= [];
    const existing = records.find(record => record.actorId === user.id && record.evidenceRoot === submission.evidenceRoot && record.resultDigest === resultDigest);
    if (existing) return { ...comparison, record: existing, duplicate: true };
    if (records.length >= MAX_REPLAY_COMPARISONS) throw new PilotError(409, `This task has reached its limit of ${MAX_REPLAY_COMPARISONS} saved replay comparisons. Existing records remain available in the task history.`);
    // Imported reasons may contain sensitive local paths or arbitrary text. Keep
    // only fixed diagnostic descriptions; the complete report stays with its author.
    const differences = comparison.diagnosis === "missing-material" ? ["The imported report indicates missing replay material."]
      : comparison.diagnosis === "inconclusive" ? ["The original or imported execution report is inconclusive."]
      : comparison.differences;
    const record: VectorReplayComparison = {
      id: randomUUID(), submissionId: submission.id, evidenceRoot: submission.evidenceRoot,
      actorId: user.id, actorName: user.name, at: new Date().toISOString(), resultDigest,
      diagnosis: comparison.diagnosis, matches: comparison.matches, differences,
      outcome: replayed.outcome, source: "participant-import",
    };
    records.push(record);
    event(state, task, user, "replay.compared", `Imported replay report compared: ${comparison.diagnosis}. This records a participant-provided report, not a server execution attestation.`);
    return { ...comparison, record, duplicate: false };
  });
}
export async function taskBundle(id: string, token?: string) {
  const { task } = await getTask(id, token);
  const source = await readFile("fixtures/reference/src/GasTarget.sol", "utf8");
  if (sha256(source) !== task.manifest.inputs.sourceSha256) throw new PilotError(409, "The committed source snapshot is unavailable in this adapter installation.");
  return { manifest: task.manifest, manifestHash: task.manifestHash, source, sourcePath: task.manifest.inputs.sourcePath };
}
