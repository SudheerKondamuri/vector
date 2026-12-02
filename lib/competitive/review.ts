import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { PilotError } from "../pilot-server/errors.ts";
import type { PilotState } from "../pilot-server/store.ts";
import { object, onlyKeys } from "../pilot-server/validation.ts";
import { canonicalJson } from "../vector/canonical.ts";
import { chainTimes, observeChain, type MarketTask } from "./funding.ts";
import { marketTask } from "./marketplace.ts";
import { selectWinner, type Candidate } from "./selection.ts";
import { transaction } from "./service.ts";
import { appointedReviewer, evidenceData, submissionById, submissionColumns, submissionTables, type Submission } from "./submissions.ts";

export const day = BigInt(86400);
type CriterionResult = { criterion: string; status: string; metric?: number };
type JudgedSubmission = Candidate & { bundleHash: string; payoutAddress: string; outcomes: CriterionResult[]; evidenceHash: string | null };
type OutcomeDocument = { version: number; taskId: string; manifestHash: string; candidates: JudgedSubmission[]; winner: string | null; status: "pending" | "winner" | "no-eligible" };
export type ResolutionDocument = OutcomeDocument & { reviewerId: string; reason: string; escrowKey: string; decision: "pay" | "refund"; recipient: string; artifactHash: string | null };
type StoredDocument<T> = { content: Buffer; digest: string; createdAt: Date; document: T };

const missing = () => new PilotError(404, "The competition review record is unavailable to this account.");
const conflict = (message: string) => new PilotError(409, message);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function requiredId(value: unknown) {
  if (typeof value !== "string" || !uuid.test(value)) throw new PilotError(400, "Select a valid submission or dispute.");
  return value;
}

function reasoning(value: unknown) {
  if (typeof value !== "string" || value.trim().length < 12 || value.length > 2000 || value.includes("\0")) {
    throw new PilotError(400, "Provide a specific reason of 12 to 2,000 characters.");
  }
  return value.trim();
}

export async function reviewClock(client: PoolClient, task: MarketTask, needsFunding = true) {
  const observation = await observeChain(client, task);
  if (!observation || (needsFunding && observation.status !== 1)) throw conflict("The task needs a confirmed funded escrow.");
  const { submissionEnd, challengeEnd, reviewSeconds } = chainTimes(task.draft);
  const reviewEnd = submissionEnd + reviewSeconds;
  const now = observation.timestamp;
  const stage = now < submissionEnd ? "submission" : now < reviewEnd ? "sponsor-review" : now < challengeEnd ? "challenge"
    : now < challengeEnd + day ? "primary" : now < challengeEnd + day * BigInt(2) ? "backup" : "unresolved";
  return { now, stage, challengeEnd, chainStatus: observation.status };
}

export async function requireActiveReviewer(client: PoolClient, task: MarketTask, accounts: PilotState, actor: string, stage: string) {
  const appointed = stage === "primary" ? task.draft.primaryReviewerId : stage === "backup" ? task.draft.backupReviewerId : null;
  if (appointed !== actor || !(await appointedReviewer(client, task, accounts, actor))) {
    throw new PilotError(403, "Only the currently appointed independent reviewer can act in this window.");
  }
}

export async function readResolution(client: PoolClient, taskId: string) {
  return stored<ResolutionDocument>(client, "resolutions", taskId);
}

async function stored<T>(client: PoolClient, table: "resolutions" | "provisional", taskId: string): Promise<StoredDocument<T> | null> {
  const { rows: [row] } = await client.query<Omit<StoredDocument<T>, "document">>(
    `SELECT content, digest, created_at AS "createdAt" FROM vector_competitive_${table} WHERE task_id = $1`, [taskId],
  );
  return row ? { ...row, document: JSON.parse(row.content.toString("utf8")) as T } : null;
}

async function candidates(client: PoolClient, task: MarketTask, rulings: boolean): Promise<JudgedSubmission[]> {
  const { rows: submissions } = await client.query<Submission & { evidence: Buffer | null; evidenceHash: string | null }>(
    `SELECT ${submissionColumns}, e.content AS evidence, e.digest AS "evidenceHash" FROM ${submissionTables}
     LEFT JOIN LATERAL (SELECT content, digest FROM vector_competitive_evidence WHERE submission_id = s.id ORDER BY attempt DESC LIMIT 1) e ON true
     WHERE s.task_id = $1 ORDER BY s.created_at, s.id`, [task.id],
  );
  const { rows: human } = await client.query<{ submission_id: string; criterion: string; outcome: string }>(
    `SELECT a.submission_id, a.criterion, a.outcome, 1 AS priority FROM vector_competitive_assessments a JOIN vector_competitive_submissions s ON s.id = a.submission_id
     WHERE s.task_id = $1 ${rulings ? `UNION ALL SELECT r.submission_id, r.criterion, r.outcome, 2 AS priority FROM vector_competitive_reviewer_assessments r
       JOIN vector_competitive_submissions s ON s.id = r.submission_id WHERE s.task_id = $1` : ""} ORDER BY priority`, [task.id],
  );
  const assessments = new Map(human.map(item => [`${item.submission_id}/${item.criterion}`, item.outcome]));
  return submissions.map(submission => {
    const automated = (submission.evidence ? JSON.parse(submission.evidence.toString("utf8")).results : []) as CriterionResult[];
    const outcomes = task.draft.criteria!.map(criterion => {
      if (criterion.method === "sponsor-review@1") return { criterion: criterion.id, status: assessments.get(`${submission.id}/${criterion.id}`) ?? "pending-human-review" };
      return automated.find(item => item.criterion === criterion.id) ?? { criterion: criterion.id, status: "not-evaluated" };
    });
    const eligibility = outcomes.some(item => item.status === "failed") ? "ineligible"
      : outcomes.every(item => item.status === "passed") ? "eligible" : "pending";
    const metric = outcomes.find(item => item.criterion === task.draft.selection?.metric)?.metric;
    return { id: submission.id, at: submission.createdAt.toISOString(), eligibility, outcomes, ...(metric === undefined ? {} : { metric }),
      bundleHash: submission.bundleHash, payoutAddress: submission.payoutAddress, evidenceHash: submission.evidenceHash };
  });
}

async function nomination(client: PoolClient, taskId: string) {
  const { rows: [row] } = await client.query<{ id: string; reason: string }>("SELECT submission_id AS id, reason FROM vector_competitive_nominations WHERE task_id = $1", [taskId]);
  return row;
}

function outcome(task: MarketTask, entries: JudgedSubmission[], selected?: string): OutcomeDocument {
  const winner = selectWinner(task.draft.selection!, entries, selected);
  return { version: 1, taskId: task.id, manifestHash: task.digest, candidates: entries, winner: winner ?? null,
    status: winner === undefined ? "pending" : winner === null ? "no-eligible" : "winner" };
}

async function provisional(client: PoolClient, task: MarketTask) {
  const existing = await stored<OutcomeDocument>(client, "provisional", task.id);
  if (existing) return existing.document;
  const draft = outcome(task, await candidates(client, task, false), (await nomination(client, task.id))?.id);
  await client.query("INSERT INTO vector_competitive_provisional (task_id,content) VALUES ($1,$2)", [task.id, Buffer.from(canonicalJson(draft))]);
  return draft;
}

type Dispute = { id: string; submissionId: string; actorId: string; criterion: string | null; reason: string; at: Date; counterargument: string | null; outcome: string | null; ruling: string | null; reviewerId: string | null };
async function disputes(client: PoolClient, taskId: string, operator?: string) {
  return (await client.query<Dispute>(`SELECT d.id, d.submission_id AS "submissionId", d.actor_id AS "actorId", d.criterion, d.reason,
    d.created_at AS at, a.reason AS counterargument, r.outcome, r.reason AS ruling, r.actor_id AS "reviewerId"
    FROM vector_competitive_disputes d LEFT JOIN vector_competitive_counterarguments a ON a.dispute_id=d.id LEFT JOIN vector_competitive_rulings r ON r.dispute_id=d.id
    WHERE d.task_id=$1 ${operator ? "AND d.actor_id=$2" : ""} ORDER BY d.created_at, d.id`, operator ? [taskId, operator] : [taskId])).rows;
}

export function reviewView(taskId: string, token: string, human: boolean, includeAudit = false) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, taskId);
    const full = human && (task.ownerId === actor.id || await appointedReviewer(client, task, accounts, actor.id));
    const { rows: [entry] } = await client.query<{ id: string }>("SELECT id FROM vector_competitive_submissions WHERE task_id=$1 AND operator_id=$2", [taskId, actor.id]);
    if (!full && !entry) throw missing();
    const { stage, chainStatus } = await reviewClock(client, task, false);
    const afterReview = !["submission", "sponsor-review"].includes(stage);
    const initial = afterReview ? chainStatus === 1 ? await provisional(client, task) : (await stored<OutcomeDocument>(client, "provisional", taskId))?.document : null;
    const record = await readResolution(client, taskId);
    const relevant = (value: OutcomeDocument | null | undefined) => !value ? null : full ? value : { status: value.status, winner: value.winner,
      candidates: value.candidates.filter(item => item.id === entry?.id) };
    const selected = await nomination(client, taskId);
    const audit = includeAudit ? await auditHistory(client, taskId, full ? undefined : actor.id) : null;
    return { stage, chainStatus, manifestHash: task.digest, ownSubmission: entry?.id ?? null, title: task.draft.title,
      selection: task.draft.selection, criteria: task.draft.criteria, nomination: full ? selected ?? null : null,
      role: human && task.ownerId === actor.id ? "sponsor" : full ? "reviewer" : "participant",
      activeReviewer: full && ((stage === "primary" && task.draft.primaryReviewerId === actor.id) || (stage === "backup" && task.draft.backupReviewerId === actor.id)),
      provisional: relevant(initial), resolution: relevant(record?.document), resolutionHash: record?.digest ?? null,
      candidates: full ? await candidates(client, task, true) : [], disputes: await disputes(client, taskId, full ? undefined : actor.id),
      ...(audit ? { audit } : {}) };
  }, "submissions:read");
}

async function auditHistory(client: PoolClient, taskId: string, actor?: string) {
  const { rows: lifecycle } = await client.query(`SELECT action, occurred_at AS at FROM vector_competitive_audit WHERE task_id=$1 ORDER BY id`, [taskId]);
  const { rows: reservations } = await client.query(`SELECT id, operator_id AS "operatorId", payout_address AS "payoutAddress",
    created_at AS "createdAt", expires_at AS "expiresAt", closed_at AS "closedAt", state FROM vector_competitive_reservations
    WHERE task_id=$1 AND ($2::text IS NULL OR operator_id=$2) ORDER BY created_at,id`, [taskId, actor ?? null]);
  const { rows: submissions } = await client.query<Submission>(`SELECT ${submissionColumns} FROM ${submissionTables}
    WHERE s.task_id=$1 AND ($2::text IS NULL OR s.operator_id=$2) ORDER BY s.created_at,s.id`, [taskId, actor ?? null]);
  const evidence = await Promise.all(submissions.map(async item => {
    const record = await evidenceData(client, item.id);
    return { submission: item, job: record.job, receipts: record.receipts.map(receipt => ({ attempt: receipt.attempt, status: receipt.status, evidenceHash: receipt.evidenceHash })),
      assessments: record.assessments, reviewerAssessments: record.reviewerAssessments };
  }));
  return { lifecycle, reservations, evidence };
}

export function nominateWinner(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "reason"]);
  const id = requiredId(input.submissionId);
  const reason = reasoning(input.reason);
  return transaction(token, async (client, actor) => {
    const task = await marketTask(client, taskId);
    if (task.ownerId !== actor.id) throw missing();
    if (task.draft.selection?.method !== "sponsor-choice" || (await reviewClock(client, task)).stage !== "sponsor-review") {
      throw conflict("This agreement does not permit nomination at the current stage.");
    }
    if (!(await candidates(client, task, false)).some(item => item.id === id && item.eligibility === "eligible")) throw conflict("Nominate an eligible submission.");
    const inserted = await client.query("INSERT INTO vector_competitive_nominations (task_id,submission_id,actor_id,reason) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [taskId, id, actor.id, reason]);
    if (!inserted.rowCount) throw conflict("A provisional sponsor nomination is already recorded.");
    return { nominated: id };
  });
}

export function openDispute(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "criterion", "reason"]);
  const submissionId = requiredId(input.submissionId);
  const reason = reasoning(input.reason);
  return transaction(token, async (client, actor) => {
    const task = await marketTask(client, taskId);
    const entry = await submissionById(client, submissionId);
    if (entry.operatorId !== actor.id || entry.taskId !== taskId) throw missing();
    if ((await reviewClock(client, task)).stage !== "challenge") throw conflict("Disputes open in the committed challenge window.");
    const snapshot = await provisional(client, task);
    const own = snapshot.candidates.find(item => item.id === submissionId);
    const criterion = input.criterion ?? null;
    if (criterion !== null && !own?.outcomes.some(item => item.criterion === criterion && item.status !== "passed")) {
      throw new PilotError(400, "A criterion challenge must cite a disputed criterion on your submission.");
    }
    if (criterion === null && snapshot.winner === submissionId) throw conflict("This submission already has the provisional selection.");
    const id = randomUUID();
    const inserted = await client.query(`INSERT INTO vector_competitive_disputes (id,task_id,submission_id,actor_id,criterion,reason)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [id, taskId, submissionId, actor.id, criterion, reason]);
    if (!inserted.rowCount) throw conflict("This challenge is already recorded.");
    return { id };
  }, "submissions:write");
}

export function counterDispute(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["disputeId", "reason"]);
  const id = requiredId(input.disputeId);
  const reason = reasoning(input.reason);
  return transaction(token, async (client, actor) => {
    const task = await marketTask(client, taskId);
    if (task.ownerId !== actor.id || !(await disputes(client, taskId)).some(item => item.id === id)) throw missing();
    if ((await reviewClock(client, task)).stage !== "challenge") throw conflict("The counterargument window has closed.");
    const inserted = await client.query("INSERT INTO vector_competitive_counterarguments (dispute_id,actor_id,reason) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [id, actor.id, reason]);
    if (!inserted.rowCount) throw conflict("The counterargument is already recorded.");
    return { recorded: true };
  });
}

async function canReview(client: PoolClient, task: MarketTask, accounts: PilotState, actor: string) {
  await requireActiveReviewer(client, task, accounts, actor, (await reviewClock(client, task)).stage);
  if (await readResolution(client, task.id)) throw conflict("The final resolution is already frozen.");
  await provisional(client, task);
}

async function assess(client: PoolClient, task: MarketTask, submission: string, criterion: unknown, outcome: unknown, actor: string, reason: string) {
  if ((await submissionById(client, submission)).taskId !== task.id) throw missing();
  if (!task.draft.criteria!.some(item => item.id === criterion && item.method === "sponsor-review@1") || (outcome !== "passed" && outcome !== "failed")) {
    throw new PilotError(400, "Independent human assessment applies only to a committed human criterion.");
  }
  const inserted = await client.query(`INSERT INTO vector_competitive_reviewer_assessments (submission_id,criterion,actor_id,outcome,reason)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [submission, criterion, actor, outcome, reason]);
  if (!inserted.rowCount) throw conflict("The independent criterion ruling is already recorded.");
}

export function independentAssessment(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "criterion", "outcome", "reason"]);
  const id = requiredId(input.submissionId);
  const reason = reasoning(input.reason);
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, taskId);
    await canReview(client, task, accounts, actor.id);
    const target = (await candidates(client, task, true)).find(item => item.id === id)?.outcomes.find(item => item.criterion === input.criterion);
    if (target?.status !== "pending-human-review") throw conflict("Use a challenge ruling to replace an assessment. This criterion is not pending.");
    await assess(client, task, id, input.criterion, input.outcome, actor.id, reason);
    return { recorded: true };
  });
}

export function ruleOnDispute(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["disputeId", "outcome", "reason"]);
  const id = requiredId(input.disputeId);
  const reason = reasoning(input.reason);
  if (input.outcome !== "upheld" && input.outcome !== "dismissed") throw new PilotError(400, "Choose whether to uphold or dismiss the challenge.");
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, taskId);
    await canReview(client, task, accounts, actor.id);
    const challenge = (await disputes(client, taskId)).find(item => item.id === id);
    if (!challenge) throw missing();
    if (challenge.outcome) throw conflict("This challenge has already been decided.");
    if (input.outcome === "upheld" && challenge.criterion) {
      await assess(client, task, challenge.submissionId, challenge.criterion, "passed", actor.id, reason);
    }
    await client.query("INSERT INTO vector_competitive_rulings (dispute_id,actor_id,outcome,reason) VALUES ($1,$2,$3,$4)", [id, actor.id, input.outcome, reason]);
    return { recorded: true };
  });
}

export function finalizeResolution(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["reason", "selection"]);
  const reason = reasoning(input.reason);
  const selection = input.selection === undefined ? undefined : requiredId(input.selection);
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketTask(client, taskId);
    await canReview(client, task, accounts, actor.id);
    const cases = await disputes(client, taskId);
    if (cases.some(item => !item.outcome)) throw conflict("Resolve every open dispute before finalizing.");
    const entries = await candidates(client, task, true);
    const preferred = (await nomination(client, taskId))?.id;
    const reopened = task.draft.selection?.method === "sponsor-choice" && cases.some(item => !item.criterion && item.outcome === "upheld");
    const fallbackAllowed = task.draft.selection?.method === "sponsor-choice" && (!preferred
      || !entries.some(item => item.id === preferred && item.eligibility === "eligible") || reopened);
    if (selection && !fallbackAllowed) throw conflict("The committed selection cannot be overridden in this case.");
    const decided = outcome(task, entries, selection ?? (reopened ? undefined : preferred));
    if (decided.status === "pending") throw conflict("Eligibility or selection is still unresolved. A pending criterion cannot justify a refund.");
    const winner = entries.find(item => item.id === decided.winner);
    const record: ResolutionDocument = { ...decided, reviewerId: actor.id, reason, escrowKey: task.escrowKey!, decision: winner ? "pay" : "refund",
      recipient: winner?.payoutAddress ?? task.sponsor!, artifactHash: winner?.bundleHash ?? null };
    await client.query("INSERT INTO vector_competitive_resolutions (task_id,content) VALUES ($1,$2)", [taskId, Buffer.from(canonicalJson(record))]);
    return { resolution: record, resolutionHash: (await readResolution(client, taskId))!.digest };
  });
}
