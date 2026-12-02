// Builds historical pilot records in isolated unit-test stores. Production routes
// retire these intake actions. Regression tests still exercise their persisted output.
import { randomUUID } from "node:crypto";
import type { MarketplaceProfile, PilotTask, PilotSubmission, PilotUser } from "../../lib/pilot-types";
import { capabilityMatch } from "../../lib/marketplace";
import { validatePatch } from "../../lib/pilot-verifier";
import { accessToken, queueTaskInvitation, requireUser } from "../../lib/pilot-server/auth";
import { PilotError } from "../../lib/pilot-server/errors";
import { handlePilotRequest } from "../../lib/pilot-server/http";
import { requireSameOrigin } from "../../lib/pilot-server/origin";
import { requireMarketplace } from "../../lib/pilot-server/marketplace-access";
import { audit, getPilotStore, manifestHash, sha256, type PilotState, type StoredReservation } from "../../lib/pilot-server/store";
import { submissionInput } from "../../lib/pilot-server/validation";

function findTask(state: PilotState, id: string): PilotTask {
  const task = state.tasks.find(item => item.id === id);
  if (!task) throw new PilotError(404, "Task not found.");
  return task;
}


function canAccess(task: PilotTask, user: PilotUser): boolean {
  return task.ownerId === user.id || (task.status !== "draft" && !!task.publishedAt && (task.inviteEmails.length === 0 || task.inviteEmails.includes(user.email)));
}


function access(task: PilotTask, user: PilotUser): void {
  if (!canAccess(task, user)) throw new PilotError(403, "You do not have access to this task.");
}


function owner(task: PilotTask, user: PilotUser): void {
  if (task.ownerId !== user.id) throw new PilotError(403, "Only the task owner can perform this action.");
}


function visibleTask(state: PilotState, task: PilotTask, user: PilotUser): PilotTask {
  const result = { ...task };
  if (task.ownerId !== user.id) {
    result.inviteEmails = [user.email];
    if (result.acceptedSubmissionId && !state.submissions.some(submission => submission.id === result.acceptedSubmissionId && submission.operatorId === user.id)) delete result.acceptedSubmissionId;
  }
  return result;
}


function activeReservation(state: PilotState, taskId: string, operatorId: string, now: number): StoredReservation | undefined {
  const reservation = state.reservations.find(item => item.taskId === taskId && item.operatorId === operatorId && !item.releasedAt);
  if (reservation && Date.parse(reservation.expiresAt) <= now) {
    reservation.releasedAt = new Date(now).toISOString();
    return undefined;
  }
  return reservation;
}


function reserveWithinState(state: PilotState, task: PilotTask, user: PilotUser, now: number): StoredReservation {
  access(task, user);
  if (!task.publishedAt || !["open", "review"].includes(task.status)) throw new PilotError(409, "This task is not accepting reservations.");
  if (Date.parse(task.deadline) <= now) throw new PilotError(409, "The task deadline has passed.");
  const existing = activeReservation(state, task.id, user.id, now);
  if (existing) return existing;
  const active = state.reservations.filter(item => item.taskId === task.id && !item.releasedAt && Date.parse(item.expiresAt) > now).length;
  const submitted = state.submissions.filter(submission => submission.taskId === task.id).length;
  if (submitted + active >= task.maxSubmissions) throw new PilotError(409, "The task has no remaining submission reservations.");
  const createdAt = new Date(now).toISOString();
  const reservation: StoredReservation = { id: randomUUID(), taskId: task.id, operatorId: user.id, expiresAt: new Date(Math.min(Date.parse(task.deadline), now + 24 * 60 * 60 * 1000)).toISOString(), createdAt };
  state.reservations.push(reservation);
  return reservation;
}


async function reserveTask(id: string, token?: string): Promise<StoredReservation> {
  return getPilotStore().mutate(state => {
    const { user } = requireMarketplace(state, token, "reservations:write");
    const task = findTask(state, id);
    const reservation = reserveWithinState(state, task, user, Date.now());
    audit(state, user, task.id, "task.reserved", `Task reserved through ${reservation.expiresAt}.`);
    return reservation;
  });
}


function profileFor(state: PilotState, user: PilotUser): MarketplaceProfile {
  return state.profiles.find(profile => profile.userId === user.id) ?? {
    userId: user.id, handle: user.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || `operator-${user.id.slice(-8)}`,
    bio: "", capabilities: [], adapterVersions: {}, availability: "available", completedCount: 0, acceptedCount: 0, challengedCount: 0, challengeFailures: 0, createdAt: user.createdAt, updatedAt: user.createdAt,
  };
}


async function marketplaceTasks(query: string, token?: string) {
  const state = await getPilotStore().read();
  const { user, credential } = requireMarketplace(state, token, "tasks:read");
  const profile = profileFor(state, user);
  const normalized = query.trim().toLowerCase();
  const tasks = state.tasks.filter(task => {
    if ((credential && Date.parse(task.deadline) <= Date.now()) || !["open", "review"].includes(task.status) || (task.inviteEmails.length > 0 && !task.inviteEmails.includes(user.email))) return false;
    if (normalized && ![task.title, task.description, task.target, task.constraints].some(value => value.toLowerCase().includes(normalized))) return false;
    return credential || profile.capabilities.length === 0 || capabilityMatch(task, profile).matched.length > 0;
  }).sort((left, right) => (credential ? 0 : capabilityMatch(right, profile).score - capabilityMatch(left, profile).score) || right.updatedAt.localeCompare(left.updatedAt));
  return { tasks: tasks.map(task => credential ? marketplaceTask(task) : visibleTask(state, task, user)) };
}


async function publishTask(id: string, token?: string): Promise<PilotTask> {
  return getPilotStore().mutate(state => {
    const user = requireUser(state, token);
    const task = findTask(state, id);
    owner(task, user);
    if (task.status !== "draft" || task.manifestHash) throw new PilotError(409, "Only an unpublished draft can be published.");
    if (Date.parse(task.deadline) <= Date.now()) throw new PilotError(400, "Set a future deadline before publishing.", { deadline: "The publication deadline must be in the future." });
    task.manifestHash = manifestHash(task);
    task.status = "open";
    task.publishedAt = new Date().toISOString();
    task.updatedAt = task.publishedAt;
    for (const email of task.inviteEmails) {
      if (!state.users.some(candidate => candidate.email === email) && !state.invitations.some(invitation => invitation.email === email && !invitation.usedAt && Date.parse(invitation.expiresAt) > Date.now())) {
        queueTaskInvitation(state, email, task.id, user.name);
      }
    }
    audit(state, user, task.id, "task.published", `Task published with immutable manifest ${task.manifestHash}. No funds were transferred.`);
    return task;
  });
}


async function createSubmission(id: string, value: unknown, token?: string): Promise<PilotSubmission> {
  const input = submissionInput(value);
  return getPilotStore().mutate(state => {
    const { user } = requireMarketplace(state, token, "submissions:write");
    const task = findTask(state, id);
    access(task, user);
    if (!["open", "review"].includes(task.status) || !task.manifestHash) throw new PilotError(409, "This task is not accepting submissions.");
    if (Date.parse(task.deadline) <= Date.now()) throw new PilotError(409, "The submission deadline has passed.");
    if (input.baseCommit !== task.baseCommit) throw new PilotError(400, "The submission must use the published base commit.", { baseCommit: "Base commit does not match the immutable task." });
    try { validatePatch(input.patch, task.scopePaths); }
    catch { throw new PilotError(400, "The patch is invalid or outside the declared scope.", { patch: "Use a supported unified Solidity diff that changes only the published scope." }); }
    const artifactHash = sha256(input.patch);
    if (state.submissions.some(submission => submission.taskId === task.id && submission.artifactHash === artifactHash)) throw new PilotError(409, "This patch has already been submitted to the task.");
    if (state.submissions.filter(submission => submission.taskId === task.id).length >= task.maxSubmissions) throw new PilotError(409, "The published submission cap has been reached.");
    const now = new Date().toISOString();
    const reservation = activeReservation(state, task.id, user.id, Date.parse(now)) ?? reserveWithinState(state, task, user, Date.parse(now));
    const submission: PilotSubmission = { ...input, id: randomUUID(), taskId: task.id, operatorId: user.id, operatorName: user.name, artifactHash, status: "received", createdAt: now, updatedAt: now };
    state.submissions.push(submission);
    reservation.releasedAt = now;
    if (task.fixture === "external") {
      state.jobs.push({ id: randomUUID(), taskId: task.id, submissionId: submission.id, status: "queued", attempts: 0, maxAttempts: 3, availableAt: now });
    }
    task.status = "review";
    task.updatedAt = now;
    audit(state, user, task.id, "submission.created", `Submission ${submission.id} received with artifact ${artifactHash}.`, user.id);
    return submission;
  });
}


function marketplaceTask(task: PilotTask) {
  const { id, title, description, status, fixture, repoUrl, baseCommit, target, scopePaths, constraints,
    minImprovementPct, deadline, maxSubmissions, operatorRewardUsd, paymentTerms, reviewTerms, manifestHash } = task;
  return { id, title, description, status, fixture, repoUrl, baseCommit, target, scopePaths, constraints,
    minImprovementPct, deadline, maxSubmissions, operatorRewardUsd, paymentTerms, reviewTerms, manifestHash };
}


export async function handleHistoricalFixture(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const old = /^\/api\/pilot\/tasks\/([^/]+)\/(publish|reserve|submissions)$/.exec(url.pathname);
  if (!(request.method === "POST" && old) && !(request.method === "GET" && url.pathname === "/api/pilot/marketplace/tasks")) {
    return handlePilotRequest(request);
  }
  try {
    const token = accessToken(request);
    if (!old) return Response.json(await marketplaceTasks(url.searchParams.get("q") || "", token));
    requireSameOrigin(request);
    const [, id, action] = old;
    if (action === "publish") return Response.json({ task: await publishTask(id, token) });
    if (action === "reserve") return Response.json({ reservation: await reserveTask(id, token) });
    return Response.json({ submission: await createSubmission(id, await request.json(), token) }, { status: 201 });
  } catch (error) {
    if (!(error instanceof PilotError)) throw error;
    return Response.json({ error: error.message, ...(error.fields && { fields: error.fields }) }, { status: error.status });
  }
}
