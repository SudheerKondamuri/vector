/**
 * Review, challenge and resolution.
 *
 * Decision sources and precedence for each criterion:
 *   automated evidence (deterministic, never overridden by people) |
 *   sponsor assessment (immutable) → superseded by an independent reviewer assessment (immutable).
 * A superseded sponsor assessment stays visible and is labelled as superseded.
 *
 * Challenge kinds (only in the committed challenge window, only by a submitting participant):
 * - rejection:   a human criterion on the challenger's own submission that is not passed. Upholding it records
 *                a reviewer "passed" assessment, which restores eligibility but does not select a winner.
 * - eligibility: a human criterion that the sponsor passed on the provisional winner. Upholding it records a
 *                reviewer "failed" assessment, and selection is recalculated under the committed rule.
 * - selection:   sponsor-choice only; argues the nomination ignored the declared rules. Upholding it supersedes
 *                the nomination, and the reviewer selects among eligible entries with a reason.
 * Participants may file a rejection challenge on any criterion of their own submission that did not pass, and a
 * selection challenge under any method (spec 2.9).
 *
 * Automated evidence (provisional policy reviewer-evidence-correction@1, P2-7): reviewers never set or override a
 * deterministic result. The active reviewer may invalidate demonstrably incorrect evidence, which re-runs verification
 * of the same bytes, or declare verification unrecoverable, which leaves it unresolved (`correctVerification`).
 * Upholding a rejection challenge on an automated criterion means exactly that invalidation and re-execution.
 * A selection computed from the committed rule cannot be overridden. Agreements committed before policies were
 * recorded keep their original rule: such challenges can only be dismissed.
 *
 * Standing outcomes (policy standing-outcome@1, @4): once the challenge window has closed, the worker freezes an outcome that the
 * committed rules decide without anybody's help (`freezeEstablished`). What the sponsor left undecided counts as accepted where
 * the agreement says so, a challenge lapses 48 hours after the window, and an agreement without reviewers answers a challenge by
 * repeating the check once. Because freezing can follow right after the window, the primary reviewer may correct evidence and
 * assess what the sponsor left open during it.
 */
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import type { Directory } from "./identity.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { canonicalJson, sha256 } from "../platform/canonical.ts";
import { chainTimes, type MarketTask } from "./funding.ts";
import { authorityOf, DAY, stageAt, stageSchedule, type ChainDeadlines, type Decision, type ReviewStage } from "./lifecycle.ts";
import { marketSnapshot, marketTask } from "./marketplace.ts";
import { notify } from "./notifications.ts";
import { analyzeSelection, ranking, selectWinner, type Candidate } from "./selection.ts";
import { chainTransaction, processTransaction, type TaskChain } from "./service.ts";
import { appointedReviewer, currentSubmission, entryTables, evidenceData, submissionColumns, submissionTables, type Submission } from "./submissions.ts";
import { CHALLENGE_LAPSE_HOURS, CORRECTION_BASES, correctionsEnabled, laneOf, participationLimits, PROPOSAL_HOURS, selectionRuleOf, STANDING_SETTLEMENT_POLICY, standingTerms, type CorrectionBasis, type Lane } from "./policies.ts";
import { MAX_ROUND_ATTEMPTS } from "./jobs.ts";
import { recordsLost } from "./restores.ts";

export const day = DAY;
/** `silence`: the sponsor did not decide in time, and the agreement then counts the work as accepted. */
type Source = "automated" | "sponsor" | "reviewer" | "silence" | null;
type CriterionOutcome = { criterion: string; status: string; metric?: number; source?: Source; supersedes?: { source: "sponsor"; outcome: string }; escalated?: boolean };
type JudgedSubmission = Candidate & { /** Absent for a first submission. */ revision?: number; bundleHash: string; payoutAddress: string; outcomes: CriterionOutcome[]; evidenceHash: string | null };
type OutcomeDocument = { version: number; taskId: string; manifestHash: string; candidates: JudgedSubmission[]; winner: string | null;
  status: "pending" | "winner" | "no-eligible" | "unresolved" };
/**
 * A frozen resolution. Judgment lane and agreements before @3: version 1, with the reviewer who froze it and the reason.
 * Objective lane (@3): version 2, `lane: "objective"`, with no reviewer or reason, so it is the same canonical document
 * (and digest) whichever reviewer holds authority when it is frozen. `unresolved-refund` (@3) returns the reward to the sponsor because
 * verification that could change the outcome was declared unrecoverable; `blocking` names those submissions.
 * Under @4 both lanes use version 2 whenever the rules decide, and version 1 only when a reviewer chose among eligible entries.
 */
export type ResolutionDocument = OutcomeDocument & { reviewerId?: string; reason?: string; lane?: Lane; selectionPolicy?: string; blocking?: string[];
  escrowKey: string; decision: Decision; recipient: string; artifactHash: string | null };
type StoredDocument<T> = { content: Buffer; digest: string; createdAt: Date; document: T };
type Dispute = { id: string; kind: "rejection" | "eligibility" | "selection"; submissionId: string; actorId: string; criterion: string | null;
  targetSubmissionId: string | null; targetCriterion: string | null; reason: string; at: Date; counterargument: string | null; counteredAt: Date | null;
  outcome: string | null; ruling: string | null; reviewerId: string | null; ruledAt: Date | null };

const missing = () => new PilotError(404, "The competition review record is unavailable to this account.");
const conflict = (message: string) => new PilotError(409, message);
const frozen = () => conflict("The final resolution is already frozen.");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** The actor recorded when Vector acts by the committed rules alone. No account has this ID. */
export const RULES_ACTOR = "vector:rules";
const SPONSOR_CLOSED: ReviewStage[] = ["challenge", "primary", "backup", "recovery-primary", "recovery-backup", "unresolved"];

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

export async function reviewClock<P>(client: PoolClient, task: MarketTask, chain: TaskChain<P>, needsFunding = true) {
  const observation = await chain.observe(client, task);
  if (!observation || (needsFunding && observation.status !== 1)) throw conflict("The task needs a confirmed funded escrow.");
  const { challengeEnd } = chainTimes(task.draft);
  const now = observation.timestamp;
  const deadlines: ChainDeadlines = { readyAt: observation.readyAt, extendedTo: observation.extendedTo };
  return { now, stage: stageAt(task.draft, now, deadlines), challengeEnd, chainStatus: observation.status, headTimestamp: observation.headTimestamp, deadlines, observation };
}
type Clock = { stage: ReviewStage; now: bigint };

/** Whether a challenge that nobody ruled on has lapsed (@4): the contested result then stands. */
function lapsed(task: MarketTask, now: bigint) {
  return standingTerms(task.policies) !== null && now >= chainTimes(task.draft).challengeEnd + BigInt(CHALLENGE_LAPSE_HOURS * 3600);
}

/** Under @4 the primary reviewer can already correct evidence and assess open criteria in the challenge window. */
function earlyAuthority(task: MarketTask, stage: ReviewStage) { return stage === "challenge" && standingTerms(task.policies) ? "primary" as const : null; }

/** The reviewer holding discretionary authority in this stage (dispute rulings, corrections, judgment-lane settlement). */
export async function requireActiveReviewer(client: PoolClient, task: MarketTask, accounts: Directory, actor: string, stage: ReviewStage, early = false) {
  const authority = authorityOf(stage) ?? (early ? earlyAuthority(task, stage) : null);
  const appointed = authority === "primary" ? task.draft.primaryReviewerId : authority === "backup" ? task.draft.backupReviewerId : null;
  if (!appointed || appointed !== actor || !(await appointedReviewer(client, task, accounts, actor))) {
    throw new PilotError(403, "Only the currently appointed independent reviewer can act in this window.");
  }
}

/**
 * The reviewer role that may authorize (sign) settlement now. Objective lane (@3): either appointed reviewer, in any
 * reviewer stage. Judgment lane and agreements before @3: only the reviewer holding authority in the stage. Freezing
 * the resolution always requires stage authority (`finalizeResolution`).
 */
export async function authorizingRole(client: PoolClient, task: MarketTask, accounts: Directory, actor: string, stage: ReviewStage): Promise<"primary" | "backup"> {
  if (laneOf(task.policies) !== "objective") {
    await requireActiveReviewer(client, task, accounts, actor, stage);
    return authorityOf(stage)!;
  }
  const role = task.draft.primaryReviewerId === actor ? "primary" : task.draft.backupReviewerId === actor ? "backup" : null;
  if (!role || authorityOf(stage) === null || !(await appointedReviewer(client, task, accounts, actor))) {
    throw new PilotError(403, "Only an appointed independent reviewer can authorize settlement, and only after the challenge window and before the terminal deadline.");
  }
  return role;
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

/**
 * Judges every participant's latest submission. `rulings` includes independent reviewer assessments; `clock` marks sponsor
 * criteria that are overdue, or accepted by silence.
 */
async function candidates(client: PoolClient, task: MarketTask, rulings: boolean, clock?: Clock): Promise<JudgedSubmission[]> {
  const terms = standingTerms(task.policies);
  const sponsorClosed = Boolean(clock && SPONSOR_CLOSED.includes(clock.stage));
  // Without reviewers nobody can declare verification unrecoverable: when its retries are used up, time does.
  const givesUp = Boolean(clock && terms && !terms.reviewed && lapsed(task, clock.now));
  const { rows: submissions } = await client.query<Submission & { evidence: Buffer | null; evidenceHash: string | null; invalidated: boolean; unrecoverable: boolean; exhausted: boolean; changesRequested: boolean }>(
    `SELECT ${submissionColumns}, e.content AS evidence, e.digest AS "evidenceHash",
       EXISTS (SELECT FROM vector_competitive_corrections c WHERE c.submission_id = s.id AND c.evidence_digest = e.digest) AS invalidated,
       EXISTS (SELECT FROM vector_competitive_corrections c WHERE c.submission_id = s.id AND c.disposition = 'unrecoverable') AS unrecoverable,
       EXISTS (SELECT FROM vector_competitive_jobs j WHERE j.submission_id = s.id AND j.status = 'unresolved') AS exhausted,
       EXISTS (SELECT FROM vector_change_requests q WHERE q.submission_id = s.id) AS "changesRequested"
     FROM ${entryTables}
     LEFT JOIN LATERAL (SELECT content, digest FROM vector_competitive_evidence WHERE submission_id = s.id ORDER BY attempt DESC LIMIT 1) e ON true
     WHERE s.task_id = $1 ORDER BY s.created_at, s.id`, [task.id],
  );
  const { rows: sponsor } = await client.query<{ submission_id: string; criterion: string; outcome: string }>(`SELECT a.submission_id, a.criterion, a.outcome
    FROM vector_competitive_assessments a JOIN vector_competitive_submissions s ON s.id = a.submission_id WHERE s.task_id = $1`, [task.id]);
  const { rows: reviewer } = rulings ? await client.query<{ submission_id: string; criterion: string; outcome: string }>(`SELECT r.submission_id, r.criterion, r.outcome
    FROM vector_competitive_reviewer_assessments r JOIN vector_competitive_submissions s ON s.id = r.submission_id WHERE s.task_id = $1`, [task.id]) : { rows: [] };
  const key = (item: { submission_id: string; criterion: string }) => `${item.submission_id}/${item.criterion}`;
  const sponsorMap = new Map(sponsor.map(item => [key(item), item.outcome]));
  const reviewerMap = new Map(reviewer.map(item => [key(item), item.outcome]));
  return submissions.map(submission => {
    // Invalidated or unrecoverable evidence never decides eligibility: its criteria are pending until a new receipt exists.
    const usable = submission.evidence && !submission.invalidated && !submission.unrecoverable;
    const automated = (usable ? JSON.parse(submission.evidence!.toString("utf8")).results : []) as CriterionOutcome[];
    const checked = task.draft.criteria!.filter(item => item.method !== "sponsor-review@1").every(item => automated.find(result => result.criterion === item.id)?.status === "passed");
    const silent = Boolean(terms?.silenceAccepts) && sponsorClosed && checked && !submission.changesRequested;
    const outcomes = task.draft.criteria!.map((criterion): CriterionOutcome => {
      if (criterion.method === "sponsor-review@1") {
        const id = `${submission.id}/${criterion.id}`;
        const byReviewer = reviewerMap.get(id);
        const bySponsor = sponsorMap.get(id);
        if (byReviewer) return { criterion: criterion.id, status: byReviewer, source: "reviewer", ...(bySponsor ? { supersedes: { source: "sponsor", outcome: bySponsor } } : {}) };
        if (bySponsor) return { criterion: criterion.id, status: bySponsor, source: "sponsor" };
        if (silent) return { criterion: criterion.id, status: "passed", source: "silence" };
        return { criterion: criterion.id, status: "pending-human-review", source: null, ...(sponsorClosed ? { escalated: true } : {}) };
      }
      const result = automated.find(item => item.criterion === criterion.id);
      if (result) return { ...result, source: "automated" };
      const status = submission.unrecoverable || (givesUp && submission.exhausted) ? "unresolved" : submission.invalidated ? "re-executing" : "not-evaluated";
      return { criterion: criterion.id, status, source: "automated" };
    });
    const eligibility = outcomes.some(item => item.status === "failed") ? "ineligible"
      : outcomes.every(item => item.status === "passed") ? "eligible" : "pending";
    // Only a passed metric criterion yields a trustworthy metric (an eligible entry always has one).
    const measured = outcomes.find(item => item.criterion === task.draft.selection?.metric);
    const metric = measured?.status === "passed" ? measured.metric : undefined;
    return { id: submission.id, at: submission.createdAt.toISOString(), ...(submission.revision > 1 ? { revision: submission.revision } : {}), eligibility, outcomes, ...(metric === undefined ? {} : { metric }),
      bundleHash: submission.bundleHash, payoutAddress: submission.payoutAddress, evidenceHash: usable ? submission.evidenceHash : null };
  });
}

async function nomination(client: PoolClient, taskId: string) {
  const { rows: [row] } = await client.query<{ id: string; reason: string; actorId: string; at: Date }>(`SELECT submission_id AS id, reason,
    actor_id AS "actorId", created_at AS at FROM vector_competitive_nominations WHERE task_id = $1`, [taskId]);
  return row;
}

function outcome(task: MarketTask, entries: JudgedSubmission[], selected?: string): OutcomeDocument {
  const winner = selectWinner(task.draft.selection!, entries, selected, selectionRuleOf(task.policies));
  return { version: 1, taskId: task.id, manifestHash: task.digest, candidates: entries, winner: winner ?? null,
    status: winner === undefined ? "pending" : winner === null ? "no-eligible" : "winner" };
}

/**
 * The challenge baseline: the sponsor-level outcome once sponsor review has closed. It is recorded on the first
 * state-changing action after that point (never by a read) and is immutable afterwards.
 */
async function baseline(client: PoolClient, task: MarketTask, persist: boolean, clock?: Clock) {
  const existing = await stored<OutcomeDocument>(client, "provisional", task.id);
  if (existing) return { document: existing.document, recorded: true, digest: existing.digest };
  const document = outcome(task, await candidates(client, task, false, clock), (await nomination(client, task.id))?.id);
  if (persist) {
    await client.query("INSERT INTO vector_competitive_provisional (task_id,content) VALUES ($1,$2) ON CONFLICT DO NOTHING", [task.id, Buffer.from(canonicalJson(document))]);
    return { document: (await stored<OutcomeDocument>(client, "provisional", task.id))!.document, recorded: true, digest: null };
  }
  return { document, recorded: false, digest: null };
}

/**
 * Whether a reviewer may uphold this challenge. A computed selection is never overridden. A rejection on an automated
 * criterion can be upheld only under the correction policy, and then only as invalidation and re-execution.
 */
export function upholdable(task: Pick<MarketTask, "draft" | "policies">, item: Pick<Dispute, "kind" | "criterion">) {
  if (standingTerms(task.policies)?.reviewed === false) return false;
  if (item.kind === "rejection") return automatedCriterion(task, item.criterion) ? correctionsEnabled(task.policies) : true;
  if (item.kind === "selection") return task.draft.selection?.method === "sponsor-choice";
  return true;
}

function automatedCriterion(task: Pick<MarketTask, "draft">, criterion: string | null) {
  const method = task.draft.criteria!.find(item => item.id === criterion)?.method;
  return Boolean(method && method !== "sponsor-review@1");
}

async function disputes(client: PoolClient, taskId: string, operator?: string) {
  return (await client.query<Dispute>(`SELECT d.id, CASE WHEN d.criterion IS NOT NULL THEN 'rejection' WHEN d.target_submission_id IS NOT NULL THEN 'eligibility' ELSE 'selection' END AS kind,
    d.submission_id AS "submissionId", d.actor_id AS "actorId", d.criterion, d.target_submission_id AS "targetSubmissionId", d.target_criterion AS "targetCriterion",
    d.reason, d.created_at AS at, a.reason AS counterargument, a.created_at AS "counteredAt", r.outcome, r.reason AS ruling, r.actor_id AS "reviewerId", r.created_at AS "ruledAt"
    FROM vector_competitive_disputes d LEFT JOIN vector_competitive_counterarguments a ON a.dispute_id=d.id LEFT JOIN vector_competitive_rulings r ON r.dispute_id=d.id
    WHERE d.task_id=$1 ${operator ? "AND d.actor_id=$2" : ""} ORDER BY d.created_at, d.id`, operator ? [taskId, operator] : [taskId])).rows;
}

/**
 * A sponsor-choice nomination is superseded when a selection challenge is upheld, or the nominee is conclusively
 * ineligible or its verification was declared unrecoverable (it can never be paid; a reviewer then selects among the
 * eligible entries, and only if none exists can the unresolved refund apply). A nominee whose verification is merely
 * pending (re-executing, or awaiting a human criterion) is not superseded: the outcome waits for it.
 */
function nominationState(task: MarketTask, nominated: string | undefined, cases: Dispute[], entries: JudgedSubmission[]) {
  if (task.draft.selection?.method !== "sponsor-choice" || !nominated) return { superseded: false, supersededBy: null as string | null };
  const upheld = cases.find(item => item.kind === "selection" && item.outcome === "upheld");
  if (upheld) return { superseded: true, supersededBy: `selection challenge ${upheld.id}` };
  const nominee = entries.find(item => item.id === nominated);
  if (!nominee || nominee.eligibility === "ineligible") return { superseded: true, supersededBy: "the nominee is no longer eligible" };
  if (unrecoverableEntry(nominee)) return { superseded: true, supersededBy: "the nominee's verification was declared unrecoverable" };
  return { superseded: false, supersededBy: null };
}

/** True when a criterion of the entry was declared unrecoverable (its outcome status is `unresolved`). */
function unrecoverableEntry(entry: JudgedSubmission) { return entry.outcomes.some(item => item.status === "unresolved"); }

function reviewers(task: MarketTask) { return [task.draft.primaryReviewerId, task.draft.backupReviewerId]; }

/** Who is looking at a review. `full`: the sponsor or an appointed reviewer, in person. */
export type Viewer = { actorId: string; sponsor: boolean; full: boolean; participates: boolean };

/**
 * What is decided and what is open in a review at a moment, and what the viewer can do about it. The review page passes the
 * chain's present state, the inbox the state recorded last; both therefore give the same answers by the same rules.
 */
export async function openReview(client: PoolClient, task: MarketTask, { actorId, sponsor, full, participates }: Viewer, clock: Clock, chainStatus: number, attestorRetired: boolean) {
  const { stage, now } = clock;
  const terms = standingTerms(task.policies);
  const afterReview = SPONSOR_CLOSED.includes(stage);
  const initial = afterReview ? await baseline(client, task, false, clock) : null;
  const record = await readResolution(client, task.id);
  const cases = (await disputes(client, task.id)).map(item => ({ ...item, upholdable: upholdable(task, item), lapsed: !item.outcome && (Boolean(record && terms) || lapsed(task, now)) }));
  const entries = await candidates(client, task, true, clock);
  const selected = await nomination(client, task.id);
  const supersession = nominationState(task, selected?.id, cases, entries);
  const reopened = supersession.superseded;
  const current = record ? null : outcome(task, entries, reopened ? undefined : selected?.id);
  const authority = authorityOf(stage);
  const activeReviewer = full && !sponsor && ((authority === "primary" && task.draft.primaryReviewerId === actorId) || (authority === "backup" && task.draft.backupReviewerId === actorId));
  // From the challenge window (@4) the primary reviewer can correct evidence and assess what the sponsor left open.
  const evidenceReviewer = activeReviewer || (full && !sponsor && earlyAuthority(task, stage) !== null && task.draft.primaryReviewerId === actorId);
  const lane = laneOf(task.policies);
  // Objective lane: either appointed reviewer may sign the frozen, mechanically determined resolution; freezing, like
  // corrections and rulings, stays with the reviewer holding authority in the stage.
  const authorizer = lane === "objective" ? full && !sponsor && authority !== null : activeReviewer;
  // The sponsor chose nobody, or the choice does not stand: a reviewer chooses among the submissions that meet every requirement.
  const choosing = !record && task.draft.selection?.method === "sponsor-choice" && (!selected || reopened) && entries.some(item => item.eligibility === "eligible")
    && (selectionRuleOf(task.policies) === "outcome-impact@1" || !entries.some(item => item.eligibility === "pending"));
  const freezable = !record && (choosing || current?.status !== "pending" || unresolvedRefund(task, entries, reopened ? undefined : selected?.id).length > 0);
  const open = cases.filter(item => !item.outcome && !item.lapsed);
  const pendingHuman = entries.some(item => item.outcomes.some(outcome => outcome.status === "pending-human-review" || outcome.source === "silence"));
  const { mode, maxRevisions } = participationLimits(task.policies);
  const actions = {
    requestChanges: sponsor && !record && stage === "submission" && chainStatus === 1 && maxRevisions > 1 && entries.length > 0,
    assess: sponsor && !record && ["submission", "sponsor-review"].includes(stage) && entries.some(item => item.outcomes.some(outcome => outcome.source === null)),
    nominate: sponsor && !record && stage === "sponsor-review" && task.draft.selection?.method === "sponsor-choice" && !selected,
    counter: sponsor && !record && stage === "challenge" && cases.some(item => !item.counterargument),
    challenge: !full && !record && participates && stage === "challenge",
    rule: activeReviewer && !record && open.length > 0,
    assessIndependently: evidenceReviewer && !record && pendingHuman,
    finalize: activeReviewer && freezable && !open.length,
    correct: evidenceReviewer && !record && correctionsEnabled(task.policies) && task.draft.criteria!.some(item => item.method !== "sponsor-review@1") && entries.length > 0,
    sign: authorizer && Boolean(record) && chainStatus === 1,
    /** The sponsor can have accepted work paid now (@4). It makes the outcome final. */
    release: Boolean(sponsor && terms?.release && chainStatus === 1 && !attestorRetired) && (record ? record.document.decision === "pay"
      : await releasableOutcome(client, task, clock).then(() => true, (error: unknown) => { if (error instanceof PilotError && error.status === 409) return false; throw error; })),
  };
  return { initial, record, cases, entries, selected, supersession, current, activeReviewer, choosing, lane, mode, maxRevisions, open, actions };
}

/** What people wrote in favour of the submission that is ahead. */
async function whyAhead(client: PoolClient, task: MarketTask, { id, outcomes }: JudgedSubmission, chosen: { by: "sponsor" | "reviewer"; reason: string } | null) {
  const { rows } = await client.query<{ criterion: string; by: string; reason: string }>(`SELECT criterion, reason, 'sponsor' AS by FROM vector_competitive_assessments WHERE submission_id = $1
    UNION ALL SELECT criterion, reason, 'reviewer' FROM vector_competitive_reviewer_assessments WHERE submission_id = $1`, [id]);
  return { submissionId: id, chosen, decisions: task.draft.criteria!.filter(item => item.method === "sponsor-review@1").map(({ id: criterion }) => {
    const by = outcomes.find(item => item.criterion === criterion)?.source as "sponsor" | "reviewer" | "silence" | null;
    return { criterion, by, reason: rows.find(row => row.criterion === criterion && row.by === by)?.reason ?? null };
  }) };
}

/**
 * What a viewer may know about how everybody stands. Participants (`full` false) see their own entry (`own`) only, and who is ahead only from
 * the challenge window, when they may contest it: who leads a competition that is still open is not disclosed.
 */
export function disclosure({ initial, record, cases, entries, selected, supersession, current }: Awaited<ReturnType<typeof openReview>>, stage: ReviewStage,
  { full, own, actorId }: { full: boolean; own: string | null; actorId: string }) {
  const disclosed = full || Boolean(record) || !["submission", "sponsor-review"].includes(stage);
  const relevant = (value: OutcomeDocument | null | undefined) => !value ? null : full ? value : {
    status: disclosed ? value.status : "pending", winner: disclosed ? value.winner : null,
    candidates: value.candidates.filter(item => item.id === own) };
  return { disclosed, provisional: relevant(initial?.document), current: relevant(current), resolution: relevant(record?.document), nomination: full && selected ? { ...selected, ...supersession } : null,
    // A participant sees its own entry (its outcomes and eligibility only) so the task page can show its evidence.
    candidates: full ? entries : entries.filter(item => item.id === own), disputes: full ? cases : cases.filter(item => item.actorId === actorId) };
}

export function reviewView(taskId: string, token: string, human: boolean, includeAudit = false) {
  return chainTransaction(token, { scope: "submissions:read", taskId, readOnly: true }, async (client, actor, accounts, chain) => {
    const task = await marketSnapshot(client, taskId);
    const sponsor = human && task.ownerId === actor.id;
    const full = sponsor || (human && await appointedReviewer(client, task, accounts, actor.id));
    const { rows: [entry] } = await client.query<{ id: string }>("SELECT id FROM vector_competitive_entries WHERE task_id=$1 AND operator_id=$2", [taskId, actor.id]);
    if (!full && !entry) throw missing();
    const { stage, chainStatus, now, deadlines, observation } = await reviewClock(client, task, chain, false);
    const clock = { stage, now };
    const review = await openReview(client, task, { actorId: actor.id, sponsor, full, participates: Boolean(entry) }, clock, chainStatus, Boolean(observation.attestorRetired));
    const { initial, record, entries, selected, supersession, current, activeReviewer, choosing, lane, mode, maxRevisions, actions } = review;
    const { disclosed, ...shown } = disclosure(review, stage, { full, own: entry?.id ?? null, actorId: actor.id });
    // The results of a measured competition. Other participants are not named, and see it from the challenge window on.
    const { method, direction } = task.draft.selection!;
    const standings = method !== "best-measured" || !disclosed ? null
      : ranking(direction, record?.document.candidates ?? entries).map(item => ({ result: item.metric!, own: item.id === entry?.id, ...(full ? { id: item.id } : {}) }));
    // Whoever may contest what people decided about another submission gets their reasons, and not the files. Before @4, sponsors
    // wrote these reasons for the reviewers alone.
    const ahead = full || !disclosed || !standingTerms(task.policies) ? undefined : (record?.document.candidates ?? entries).find(item => item.id === (record?.document ?? current)!.winner && item.id !== entry?.id);
    const leading = !ahead ? null : await whyAhead(client, task, ahead, record?.document.reviewerId ? { by: "reviewer", reason: record.document.reason! }
      : selected && !supersession.superseded ? { by: "sponsor", reason: selected.reason } : null);
    const audit = includeAudit ? await auditHistory(client, taskId, full ? undefined : actor.id, full || standingTerms(task.policies) !== null) : null;
    const { rows: corrections } = await client.query(`SELECT id, submission_id AS "submissionId", sequence, evidence_digest AS "invalidatedEvidence", disposition, basis,
      reason, actor_id AS "actorId", dispute_id AS "disputeId", created_at AS "createdAt" FROM vector_competitive_corrections
      WHERE task_id = $1 AND ($2::uuid IS NULL OR submission_id = $2) ORDER BY created_at, sequence`, [taskId, full ? null : entry?.id ?? null]);
    // Every submission of the participants shown, by the ID of the latest one.
    const { rows: history } = maxRevisions === 1 ? { rows: [] } : await client.query<{ entry: string; id: string; revision: number; createdAt: Date; changeRequest: { message: string; criteria: string[]; createdAt: string } | null }>(`SELECT e.id AS entry, s.id, s.revision, s.created_at AS "createdAt",
        CASE WHEN c.submission_id IS NOT NULL THEN jsonb_build_object('message', c.message, 'criteria', c.criteria, 'createdAt', c.created_at) END AS "changeRequest"
      FROM vector_competitive_entries e JOIN vector_competitive_submissions s ON s.reservation_id = e.reservation_id LEFT JOIN vector_change_requests c ON c.submission_id = s.id
      WHERE e.task_id = $1 AND ($2::uuid IS NULL OR e.id = $2) ORDER BY e.created_at, s.revision`, [taskId, full ? null : entry?.id ?? null]);
    const revisions = Object.fromEntries(Map.groupBy(history, item => item.entry).entries().map(([id, items]) => [id, items.map(({ entry: _entry, ...item }) => item)]));
    // What each participant shown delivered, in short, to compare them at a glance.
    const { rows: delivered } = await client.query<{ submissionId: string; name: string; format: string; sizeBytes: number; change: { added: number; modified: number; deleted: number } | null }>(`SELECT a.submission_id AS "submissionId", a.name, a.format,
        coalesce(a.object_bytes, octet_length(a.content))::float8 AS "sizeBytes", CASE WHEN a.change IS NOT NULL THEN jsonb_build_object('added', a.change->'added', 'modified', a.change->'modified', 'deleted', jsonb_array_length(a.change->'deleted')) END AS change
      FROM vector_competitive_entries e JOIN vector_competitive_artifacts a ON a.submission_id = e.id WHERE e.task_id = $1 AND ($2::uuid IS NULL OR e.id = $2) ORDER BY a.name COLLATE "C"`, [taskId, full ? null : entry?.id ?? null]);
    const deliveries = Object.fromEntries(Map.groupBy(delivered, item => item.submissionId).entries().map(([id, items]) => [id, items.map(({ submissionId: _id, ...item }) => item)]));
    return { stage, chainStatus, deliveries, choosing: full && choosing, choosesParticipant: sponsor && mode === "assigned", maxRevisions, revisions, chainTime: new Date(Number(now) * 1000).toISOString(), schedule: stageSchedule(task.draft), reviewed: Boolean(task.draft.primaryReviewerId), ...(deadlines.extendedTo ? { reviewersActUntil: new Date(Number(deadlines.extendedTo) * 1000).toISOString() } : {}), manifestHash: task.digest,
      ownSubmission: entry?.id ?? null, title: task.draft.title, selection: task.draft.selection, criteria: task.draft.criteria,
      ...shown,
      role: sponsor ? "sponsor" : full ? "reviewer" : "participant", activeReviewer, actions,
      provisionalRecorded: initial?.recorded ?? false, resolutionHash: record?.digest ?? null, leading, standings, corrections,
      lane, recovery: stage === "recovery-primary" || stage === "recovery-backup",
      policies: task.policies ? { correction: task.policies.correction, fallback: task.policies.fallback, settlement: task.policies.settlement,
        ...(task.policies.selection ? { selection: task.policies.selection } : {}) } : null,
      ...(audit ? { audit } : {}) };
  });
}

/** For everybody involved, or for one participant (`actor`). `rationale`: with a reviewer's reason for the final outcome. */
async function auditHistory(client: PoolClient, taskId: string, actor: string | undefined, rationale: boolean) {
  const { rows: lifecycle } = await client.query(`SELECT action, occurred_at AS at FROM vector_competitive_audit WHERE task_id=$1 ORDER BY id`, [taskId]);
  const { rows: reservations } = await client.query(`SELECT id, operator_id AS "operatorId", payout_address AS "payoutAddress",
    created_at AS "createdAt", expires_at AS "expiresAt", closed_at AS "closedAt", state FROM vector_competitive_reservations
    WHERE task_id=$1 AND ($2::text IS NULL OR operator_id=$2) ORDER BY created_at,id`, [taskId, actor ?? null]);
  const { rows: submissions } = await client.query<Submission>(`SELECT ${submissionColumns} FROM ${submissionTables}
    WHERE s.task_id=$1 AND ($2::text IS NULL OR s.operator_id=$2) ORDER BY s.created_at,s.id`, [taskId, actor ?? null]);
  const evidence = [];
  // One after the other: a connection answers one question at a time.
  for (const item of submissions) {
    const record = await evidenceData(client, item.id);
    evidence.push({ submission: item, job: record.job, verification: record.verification,
      receipts: record.receipts.map(receipt => ({ attempt: receipt.attempt, status: receipt.status, evidenceHash: receipt.evidenceHash, current: receipt.current })),
      assessments: record.assessments, reviewerAssessments: record.reviewerAssessments });
  }
  // One chronological record of review decisions, built from the immutable tables.
  const { rows: decisions } = await client.query(`SELECT * FROM (
      SELECT 'nomination' AS kind, n.actor_id AS "actorId", n.created_at AS at, n.submission_id::text AS subject, NULL AS outcome, n.reason
        FROM vector_competitive_nominations n WHERE n.task_id = $1 AND $2::text IS NULL -- private to the sponsor and reviewers, as in reviewView
      UNION ALL SELECT 'sponsor-assessment', a.actor_id, a.created_at, a.submission_id || '/' || a.criterion, a.outcome, a.reason
        FROM vector_competitive_assessments a JOIN vector_competitive_submissions s ON s.id = a.submission_id WHERE s.task_id = $1 AND ($2::text IS NULL OR s.operator_id = $2)
      UNION ALL SELECT 'challenge', d.actor_id, d.created_at, d.id::text, NULL, d.reason FROM vector_competitive_disputes d WHERE d.task_id = $1 AND ($2::text IS NULL OR d.actor_id = $2)
      UNION ALL SELECT 'counterargument', c.actor_id, c.created_at, c.dispute_id::text, NULL, c.reason FROM vector_competitive_counterarguments c
        JOIN vector_competitive_disputes d ON d.id = c.dispute_id WHERE d.task_id = $1 AND ($2::text IS NULL OR d.actor_id = $2)
      UNION ALL SELECT 'ruling', r.actor_id, r.created_at, r.dispute_id::text, r.outcome, r.reason FROM vector_competitive_rulings r
        JOIN vector_competitive_disputes d ON d.id = r.dispute_id WHERE d.task_id = $1 AND ($2::text IS NULL OR d.actor_id = $2)
      UNION ALL SELECT 'reviewer-assessment', a.actor_id, a.created_at, a.submission_id || '/' || a.criterion, a.outcome, a.reason
        FROM vector_competitive_reviewer_assessments a JOIN vector_competitive_submissions s ON s.id = a.submission_id WHERE s.task_id = $1 AND ($2::text IS NULL OR s.operator_id = $2)
      UNION ALL SELECT 'verification-correction', c.actor_id, c.created_at, c.submission_id || ':' || c.sequence, c.disposition || '/' || c.basis, c.reason
        FROM vector_competitive_corrections c JOIN vector_competitive_submissions s ON s.id = c.submission_id WHERE c.task_id = $1 AND ($2::text IS NULL OR s.operator_id = $2)
      UNION ALL SELECT 'verification-retry', q.actor_id, q.created_at, q.submission_id || ':' || q.round, NULL, q.reason
        FROM vector_competitive_retry_requests q JOIN vector_competitive_submissions s ON s.id = q.submission_id WHERE s.task_id = $1 AND ($2::text IS NULL OR s.operator_id = $2)
      UNION ALL SELECT 'resolution', o.outcome->>'reviewerId', r.created_at, r.digest, o.outcome->>'decision', CASE WHEN $3::boolean THEN o.outcome->>'reason' END
        FROM vector_competitive_resolutions r, LATERAL (SELECT convert_from(r.content, 'UTF8')::jsonb AS outcome) o WHERE r.task_id = $1
    ) events ORDER BY at, kind`, [taskId, actor ?? null, rationale]);
  return { lifecycle, reservations, evidence, decisions };
}

export function nominateWinner(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "reason"]);
  const id = requiredId(input.submissionId);
  const reason = reasoning(input.reason);
  return chainTransaction(token, { taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    if (task.ownerId !== actor.id) throw missing();
    if (task.draft.selection?.method !== "sponsor-choice" || (await reviewClock(client, task, chain)).stage !== "sponsor-review") {
      throw conflict("This agreement does not permit nomination at the current stage.");
    }
    if (task.resolved) throw frozen();
    if (!(await candidates(client, task, false)).some(item => item.id === id && item.eligibility === "eligible")) throw conflict("Nominate an eligible submission.");
    const inserted = await client.query("INSERT INTO vector_competitive_nominations (task_id,submission_id,actor_id,reason) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [taskId, id, actor.id, reason]);
    if (!inserted.rowCount) throw conflict("A provisional sponsor nomination is already recorded.");
    return { nominated: id };
  });
}

export function openDispute(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "criterion", "target", "reason"]);
  const submissionId = requiredId(input.submissionId);
  const reason = reasoning(input.reason);
  let target: { submissionId: string; criterion: string } | null = null;
  if (input.target !== undefined) {
    const raw = object(input.target);
    onlyKeys(raw, ["submissionId", "criterion"]);
    if (typeof raw.criterion !== "string") throw new PilotError(400, "Name the contested criterion of the provisional winner.");
    target = { submissionId: requiredId(raw.submissionId), criterion: raw.criterion };
  }
  const criterion = input.criterion ?? null;
  if (criterion !== null && typeof criterion !== "string") throw new PilotError(400, "Name a committed criterion.");
  if (criterion !== null && target) throw new PilotError(400, "Challenge either your own criterion or the provisional winner's assessment, not both.");
  return chainTransaction(token, { scope: "submissions:write", taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    const entry = await currentSubmission(client, submissionId, taskId);
    if (entry.operatorId !== actor.id) throw missing();
    const clock = await reviewClock(client, task, chain);
    if (clock.stage !== "challenge") throw conflict("Disputes open in the committed challenge window.");
    if (task.resolved) throw frozen();
    const reviewed = standingTerms(task.policies)?.reviewed ?? true;
    if (!reviewed) {
      if (criterion === null) throw new PilotError(409, "This agreement has no reviewers. Only an automatic result of your own submission can be contested. The check then runs once more.", undefined, undefined, "no-reviewers");
      if ((await client.query("SELECT FROM vector_competitive_corrections WHERE submission_id = $1", [submissionId])).rowCount) {
        throw new PilotError(409, "The checks of this submission already ran once more. This agreement has no reviewers, so that result stands.", undefined, undefined, "already-repeated");
      }
    }
    const snapshot = (await baseline(client, task, true, clock)).document;
    // Challenges are judged against the sponsor-level outcome as it stands now (verification retries may have completed since the baseline).
    const live = outcome(task, await candidates(client, task, false, clock), (await nomination(client, taskId))?.id);
    const method = (id: string) => task.draft.criteria!.find(item => item.id === id)?.method;
    if (criterion !== null) {
      const own = live.candidates.find(item => item.id === submissionId)?.outcomes.find(item => item.criterion === criterion);
      if (!own || own.status === "passed") throw new PilotError(400, "A rejection challenge must cite a criterion on your submission that did not pass.");
    } else if (target) {
      if (target.submissionId === submissionId) throw new PilotError(400, "Use a rejection challenge for your own submission.");
      if (live.winner !== target.submissionId) throw conflict("Only an assessment of the current provisional winner can be contested.");
      const contested = live.candidates.find(item => item.id === target!.submissionId)?.outcomes.find(item => item.criterion === target!.criterion);
      if (method(target.criterion) !== "sponsor-review@1" || contested?.status !== "passed" || !["sponsor", "silence"].includes(contested.source!)) {
        throw new PilotError(400, "An eligibility challenge must cite a human criterion that the sponsor accepted for the provisional winner.");
      }
    } else {
      if (live.winner === submissionId || snapshot.winner === submissionId) throw conflict("This submission already has the provisional selection.");
    }
    const id = randomUUID();
    const inserted = await client.query(`INSERT INTO vector_competitive_disputes (id,task_id,submission_id,actor_id,criterion,target_submission_id,target_criterion,reason)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`, [id, taskId, submissionId, actor.id, criterion, target?.submissionId ?? null, target?.criterion ?? null, reason]);
    if (!inserted.rowCount) throw conflict("This challenge is already recorded.");
    if (!reviewed) {
      const repeated = "This agreement has no reviewers. The checks run once more on the same files, and that result stands.";
      const correction = await recordCorrection(client, task, RULES_ACTOR, { submissionId, disposition: "re-execute", basis: "contested-result", reason: repeated, disputeId: id });
      await client.query("INSERT INTO vector_competitive_rulings (dispute_id,actor_id,outcome,reason) VALUES ($1,$2,'upheld',$3)", [id, RULES_ACTOR, repeated]);
      return { id, kind: "rejection", effect: "re-execution-queued", correction };
    }
    await notify(client, { taskId, kind: "dispute-opened", subject: id, recipients: [task.ownerId, ...reviewers(task)], detail: { disputeId: id, kind: criterion ? "rejection" : target ? "eligibility" : "selection" } });
    return { id, kind: criterion ? "rejection" : target ? "eligibility" : "selection" };
  });
}

export function counterDispute(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["disputeId", "reason"]);
  const id = requiredId(input.disputeId);
  const reason = reasoning(input.reason);
  return chainTransaction(token, { taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    const challenge = (await disputes(client, taskId)).find(item => item.id === id);
    if (task.ownerId !== actor.id || !challenge) throw missing();
    if ((await reviewClock(client, task, chain)).stage !== "challenge" || task.resolved) throw conflict("The counterargument window has closed.");
    const inserted = await client.query("INSERT INTO vector_competitive_counterarguments (dispute_id,actor_id,reason) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [id, actor.id, reason]);
    if (!inserted.rowCount) throw conflict("The counterargument is already recorded.");
    await notify(client, { taskId, kind: "dispute-countered", subject: id, recipients: [challenge.actorId, ...reviewers(task)], detail: { disputeId: id } });
    return { recorded: true };
  });
}

async function canReview<P>(client: PoolClient, task: MarketTask, accounts: Directory, actor: string, chain: TaskChain<P>, early = false): Promise<Clock> {
  const { stage, now } = await reviewClock(client, task, chain);
  await requireActiveReviewer(client, task, accounts, actor, stage, early);
  if (await readResolution(client, task.id)) throw frozen();
  await baseline(client, task, true, { stage, now });
  return { stage, now };
}

/** Records an independent assessment of a human criterion. An identical existing ruling is accepted; a different one conflicts. */
async function assess(client: PoolClient, task: MarketTask, submission: string, criterion: unknown, outcome: unknown, actor: string, reason: string) {
  await currentSubmission(client, submission, task.id);
  if (!task.draft.criteria!.some(item => item.id === criterion && item.method === "sponsor-review@1") || (outcome !== "passed" && outcome !== "failed")) {
    throw new PilotError(400, "Independent human assessment applies only to a committed human criterion.");
  }
  const inserted = await client.query(`INSERT INTO vector_competitive_reviewer_assessments (submission_id,criterion,actor_id,outcome,reason)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [submission, criterion, actor, outcome, reason]);
  if (inserted.rowCount) return;
  const { rows: [existing] } = await client.query("SELECT outcome FROM vector_competitive_reviewer_assessments WHERE submission_id=$1 AND criterion=$2", [submission, criterion]);
  if (existing?.outcome !== outcome) throw conflict("An independent ruling on this criterion already records the opposite outcome.");
}

export function independentAssessment(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "criterion", "outcome", "reason"]);
  const id = requiredId(input.submissionId);
  const reason = reasoning(input.reason);
  return chainTransaction(token, { taskId }, async (client, actor, accounts, chain) => {
    const task = await marketTask(client, taskId);
    const clock = await canReview(client, task, accounts, actor.id, chain, true);
    const target = (await candidates(client, task, true, clock)).find(item => item.id === id)?.outcomes.find(item => item.criterion === input.criterion);
    if (target?.status !== "pending-human-review" && target?.source !== "silence") throw conflict("Use a challenge ruling to replace an assessment. This criterion is not pending.");
    await assess(client, task, id, input.criterion, input.outcome, actor.id, reason);
    return { recorded: true };
  });
}

type CorrectionRequest = { submissionId: string; disposition: "re-execute" | "unrecoverable"; basis: CorrectionBasis | "contested-result"; reason: string; disputeId?: string };

function correctionBasis(value: unknown): CorrectionBasis {
  if (typeof value !== "string" || !CORRECTION_BASES.includes(value as CorrectionBasis)) {
    throw new PilotError(400, `State the basis for the correction: ${CORRECTION_BASES.join(", ")}.`);
  }
  return value as CorrectionBasis;
}

/**
 * Records a verification correction (policy reviewer-evidence-correction@1) inside a reviewer transaction. Re-execution
 * invalidates the current receipt and queues the same submission bytes for evaluation again; unrecoverable leaves the
 * verification explicitly unresolved. Neither sets a result. Receipts are kept; the correction names the one it replaces.
 */
async function recordCorrection(client: PoolClient, task: MarketTask, actor: string, request: CorrectionRequest) {
  if (!correctionsEnabled(task.policies)) {
    throw new PilotError(409, "This agreement was committed before verification corrections were part of the agreement, so its automated evidence cannot be corrected.",
      undefined, undefined, "correction-not-available");
  }
  const submission = await currentSubmission(client, request.submissionId, task.id);
  if (!task.draft.criteria!.some(item => item.method !== "sponsor-review@1")) throw conflict("This task has no automated criteria to correct.");
  const { rows: [job] } = await client.query<{ status: string; attempt: number }>("SELECT status, attempt FROM vector_competitive_jobs WHERE submission_id = $1 FOR UPDATE", [submission.id]);
  if (!job || !["complete", "unresolved"].includes(job.status)) {
    throw conflict("Verification of this submission is still running. Correct it once the current evaluation has finished.");
  }
  const { rows: history } = await client.query<{ disposition: string; evidence_digest: string | null }>(
    "SELECT disposition, evidence_digest FROM vector_competitive_corrections WHERE submission_id = $1 ORDER BY sequence", [submission.id]);
  if (history.some(item => item.disposition === "unrecoverable")) throw conflict("This verification has already been declared unrecoverable.");
  const limit = task.policies!.correction.maxCorrectionsPerSubmission;
  if (history.length >= limit) {
    throw new PilotError(409, `The agreement allows ${limit} corrections per submission, and they have been used.`, undefined, undefined, "correction-limit");
  }
  const { rows: [receipt] } = await client.query<{ digest: string }>("SELECT digest FROM vector_competitive_evidence WHERE submission_id = $1 ORDER BY attempt DESC LIMIT 1", [submission.id]);
  const digest = receipt?.digest ?? null;
  if (request.disposition === "re-execute") {
    if (digest && history.some(item => item.evidence_digest === digest)) throw conflict("The current receipt is already invalidated and re-execution is pending.");
    if (job.attempt + MAX_ROUND_ATTEMPTS > 12) throw conflict("This submission has used its evaluation attempts. Declare the verification unrecoverable instead.");
  }
  const id = randomUUID();
  await client.query(`INSERT INTO vector_competitive_corrections (id, task_id, submission_id, sequence, evidence_digest, disposition, basis, reason, actor_id, dispute_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [id, task.id, submission.id, history.length + 1, digest, request.disposition, request.basis, request.reason, actor, request.disputeId ?? null]);
  if (request.disposition === "re-execute") {
    await client.query(`UPDATE vector_competitive_jobs SET status = 'queued', round_attempts = 0, available_at = clock_timestamp(), last_error = NULL,
      unresolved_at = NULL, escalated_at = NULL WHERE submission_id = $1`, [submission.id]);
  } else {
    await client.query(`UPDATE vector_competitive_jobs SET status = 'unresolved', unresolved_at = coalesce(unresolved_at, clock_timestamp()),
      escalated_at = clock_timestamp(), last_error = 'declared-unrecoverable' WHERE submission_id = $1`, [submission.id]);
  }
  await notify(client, { taskId: task.id, kind: "verification-corrected", subject: id, recipients: [submission.operatorId, task.ownerId, ...reviewers(task).filter(item => item !== actor)],
    detail: { submissionId: submission.id, disposition: request.disposition, basis: request.basis } });
  return { id, submissionId: submission.id, sequence: history.length + 1, invalidatedEvidence: digest, disposition: request.disposition,
    effect: request.disposition === "re-execute" ? "re-execution-queued" : "verification-unresolved" };
}

/** POST /reviews/:taskId/corrections: the active reviewer corrects automated evidence outside a challenge. */
export async function correctVerification(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "disposition", "basis", "reason"]);
  const submissionId = requiredId(input.submissionId);
  if (input.disposition !== "re-execute" && input.disposition !== "unrecoverable") throw new PilotError(400, "Choose re-execute or unrecoverable.");
  const request: CorrectionRequest = { submissionId, disposition: input.disposition, basis: correctionBasis(input.basis), reason: reasoning(input.reason) };
  return chainTransaction(token, { taskId }, async (client, actor, accounts, chain) => {
    const task = await marketTask(client, taskId);
    await canReview(client, task, accounts, actor.id, chain, true);
    return { correction: await recordCorrection(client, task, actor.id, request) };
  });
}

export function ruleOnDispute(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["disputeId", "outcome", "reason", "basis"]);
  const id = requiredId(input.disputeId);
  const reason = reasoning(input.reason);
  if (input.outcome !== "upheld" && input.outcome !== "dismissed") throw new PilotError(400, "Choose whether to uphold or dismiss the challenge.");
  return chainTransaction(token, { taskId }, async (client, actor, accounts, chain) => {
    const task = await marketTask(client, taskId);
    const { now } = await canReview(client, task, accounts, actor.id, chain);
    const challenge = (await disputes(client, taskId)).find(item => item.id === id);
    if (!challenge) throw missing();
    if (challenge.outcome) throw conflict("This challenge has already been decided.");
    if (lapsed(task, now)) throw new PilotError(409, "This challenge lapsed without a ruling, so the contested result stands.", undefined, undefined, "challenge-lapsed");
    let correction: Awaited<ReturnType<typeof recordCorrection>> | null = null;
    if (input.outcome === "upheld") {
      if (!upholdable(task, challenge)) {
        throw new PilotError(409, challenge.kind === "rejection"
          ? "This challenge disputes an automated result in an agreement committed before verification corrections existed. It can be dismissed with a reason but not upheld."
          : "This challenge disputes a selection computed from the committed rule. Reviewers cannot override a deterministic selection. If the evidence behind it is demonstrably incorrect, correct that evidence instead.",
        undefined, undefined, "override-not-authorized");
      }
      if (challenge.kind === "rejection" && automatedCriterion(task, challenge.criterion)) {
        // Upholding never passes an automated criterion: it invalidates the evidence and re-runs verification.
        correction = await recordCorrection(client, task, actor.id, { submissionId: challenge.submissionId, disposition: "re-execute",
          basis: correctionBasis(input.basis), reason, disputeId: id });
      } else if (challenge.kind === "rejection") await assess(client, task, challenge.submissionId, challenge.criterion, "passed", actor.id, reason);
      if (challenge.kind === "eligibility") await assess(client, task, challenge.targetSubmissionId!, challenge.targetCriterion, "failed", actor.id, reason);
    }
    await client.query("INSERT INTO vector_competitive_rulings (dispute_id,actor_id,outcome,reason) VALUES ($1,$2,$3,$4)", [id, actor.id, input.outcome, reason]);
    await notify(client, { taskId, kind: "dispute-ruled", subject: id, recipients: [challenge.actorId, task.ownerId], detail: { disputeId: id, outcome: input.outcome } });
    if (correction) return { recorded: true, effect: "re-execution-queued", correction };
    return { recorded: true, effect: input.outcome === "dismissed" ? "none" : challenge.kind === "rejection" ? "eligibility-restored"
      : challenge.kind === "eligibility" ? "eligibility-removed" : "nomination-superseded" };
  });
}

/**
 * Under @3, the submissions whose unrecoverable verification keeps the outcome open: non-empty only when every entry that
 * could change the outcome was declared unrecoverable, which justifies an unresolved-verification refund.
 */
function unresolvedRefund(task: MarketTask, entries: JudgedSubmission[], nominated?: string) {
  if (!task.policies?.selection?.unresolvedRefund) return [];
  const { winner, blocking } = analyzeSelection(task.draft.selection!, entries, nominated, selectionRuleOf(task.policies));
  return winner === undefined && blocking.length && blocking.every(id => unrecoverableEntry(entries.find(item => item.id === id)!)) ? blocking : [];
}

type Choice = { reviewer?: { id: string; reason: string | null }; selection?: string };

/**
 * The final resolution that the recorded evidence and decisions lead to at `clock`, or an error that says what is still open.
 * It records nothing. The rules decide it alone, except that under sponsor-choice a reviewer may select among eligible
 * entries when no valid nomination stands (`choice.selection`).
 */
export async function establishedOutcome(client: PoolClient, task: MarketTask, clock: Clock, choice: Choice = {}): Promise<ResolutionDocument> {
  const { reviewer, selection } = choice;
  const standing = standingTerms(task.policies) !== null;
  const cases = await disputes(client, task.id);
  if (!lapsed(task, clock.now) && cases.some(item => !item.outcome)) throw conflict("Resolve every open dispute before finalizing.");
  const entries = await candidates(client, task, true, clock);
  const preferred = (await nomination(client, task.id))?.id;
  const { superseded } = nominationState(task, preferred, cases, entries);
  const fallbackAllowed = task.draft.selection?.method === "sponsor-choice" && (!preferred || superseded);
  if (selection && !fallbackAllowed) throw conflict("The committed selection cannot be overridden in this case.");
  if (selection && !entries.some(item => item.id === selection && item.eligibility === "eligible")) throw conflict("Select an eligible submission.");
  // Under outcome-impact@1 a reviewer may choose among conclusively eligible entries while others stay unresolved.
  const othersMayWait = selectionRuleOf(task.policies) === "outcome-impact@1" || !entries.some(item => item.eligibility === "pending");
  if (fallbackAllowed && !selection && entries.some(item => item.eligibility === "eligible") && othersMayWait) {
    throw conflict("No valid sponsor nomination stands. Select an eligible submission and explain the choice against the declared selection rules.");
  }
  const nominated = selection ?? (superseded ? undefined : preferred);
  const decided = outcome(task, entries, nominated);
  const blocking = decided.status === "pending" ? unresolvedRefund(task, entries, nominated) : [];
  if (decided.status === "pending" && !blocking.length) throw conflict("Eligibility or selection is still unresolved. A pending criterion cannot justify a refund.");
  const winner = entries.find(item => item.id === decided.winner);
  const settlement = { escrowKey: task.escrowKey!, decision: (winner ? "pay" : blocking.length ? "unresolved-refund" : "refund") as Decision,
    recipient: winner?.payoutAddress ?? task.sponsor!, artifactHash: winner?.bundleHash ?? null };
  const status = blocking.length ? "unresolved" as const : decided.status;
  const lane = laneOf(task.policies);
  return lane === "objective" || (standing && !selection)
    ? { ...decided, version: 2, lane: lane!, selectionPolicy: selectionRuleOf(task.policies), status, ...(blocking.length ? { blocking } : {}), ...settlement }
    : { ...decided, status, reviewerId: reviewer!.id, reason: reviewer!.reason!, ...(blocking.length ? { blocking } : {}), ...settlement };
}

/** The outcome that the sponsor may release now, or an error that says why not. */
export async function releasableOutcome(client: PoolClient, task: MarketTask, clock: Clock) {
  const { rows: [{ entries, working }] } = await client.query<{ entries: number; working: boolean }>(`SELECT (SELECT count(*)::int FROM vector_competitive_entries WHERE task_id = $1) AS entries,
    EXISTS (SELECT FROM vector_competitive_reservations r WHERE r.task_id = $1 AND r.state = 'active' AND r.expires_at > clock_timestamp()) AS working`, [task.id]);
  if (!entries) throw new PilotError(409, "There is no submission to pay for yet.", undefined, undefined, "nothing-accepted");
  if (entries > 1 || working) throw new PilotError(409, "Somebody else has submitted or is working on this task. They can contest the outcome, so it is settled after the challenge window.", undefined, undefined, "others-involved");
  const document = await establishedOutcome(client, task, clock).catch((error: unknown) => {
    if (error instanceof PilotError && error.status === 409) throw new PilotError(409, "Accept the submission first. It must meet every requirement before it can be paid.", undefined, undefined, "nothing-accepted");
    throw error;
  });
  if (document.decision !== "pay") throw new PilotError(409, "The submission does not meet every requirement, so it cannot be paid.", undefined, undefined, "nothing-accepted");
  return document;
}

/** Records the final resolution. From here on nothing about the outcome can change; only its signature and execution are open. */
export async function freeze(client: PoolClient, task: MarketTask, record: ResolutionDocument, by: { id: string; note?: string | null }) {
  await client.query("INSERT INTO vector_competitive_resolutions (task_id,content) VALUES ($1,$2)", [task.id, Buffer.from(canonicalJson(record))]);
  const { rows: operators } = await client.query<{ operator_id: string }>("SELECT operator_id FROM vector_competitive_submissions WHERE task_id = $1", [task.id]);
  await notify(client, { taskId: task.id, kind: "resolution-finalized", subject: "final", recipients: [task.ownerId, ...reviewers(task), ...operators.map(item => item.operator_id)],
    detail: { decision: record.decision, frozenBy: by.id, ...(by.note ? { note: by.note } : {}) } });
  return { resolution: record, resolutionHash: (await readResolution(client, task.id))!.digest };
}

/**
 * Freezes the final resolution at the request of the reviewer holding authority. Judgment lane and agreements before @3: with a
 * reason. Objective lane: mechanically, without a selection, and the reason is not part of the canonical document. Under @4 the
 * worker usually got there first (`freezeEstablished`); a reviewer is needed where somebody has to choose.
 */
export function finalizeResolution(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["reason", "selection"]);
  const selection = input.selection === undefined ? undefined : requiredId(input.selection);
  return chainTransaction(token, { taskId }, async (client, actor, accounts, chain) => {
    const task = await marketTask(client, taskId);
    const objective = laneOf(task.policies) === "objective";
    const reason = objective && input.reason === undefined ? null : reasoning(input.reason);
    // Freezing ends the evidence-correction stage, so in both lanes it stays with the reviewer holding stage authority (the
    // same rule as corrections and rulings); in the objective lane either reviewer may then sign the frozen resolution.
    const clock = await canReview(client, task, accounts, actor.id, chain);
    if (objective && selection) throw conflict("An objective-lane resolution follows the committed selection rule and cannot select a submission.");
    const record = await establishedOutcome(client, task, clock, { reviewer: { id: actor.id, reason }, selection });
    return freeze(client, task, record, { id: actor.id, note: record.reason ? null : reason });
  });
}

/**
 * SQL: whether the challenge window of task `t` with manifest `m` may have closed: by the last recorded chain head or by the server
 * clock, whichever is later, so that an old record never hides a task. It only preselects. What follows is decided by the chain itself.
 */
export const challengeClosed = `extract(epoch FROM (t.draft->>'submissionDeadline')::timestamptz) + ((t.draft->>'reviewHours')::int + (t.draft->>'challengeHours')::int) * 3600
  <= greatest((SELECT c.head_timestamp FROM vector_competitive_chain_clock c WHERE c.chain_id = (convert_from(m.content, 'UTF8')::jsonb->'settlement'->>'chainId')::integer), extract(epoch FROM statement_timestamp()))`;

const FIRST = "00000000-0000-0000-0000-000000000000";
let freezeCursor = FIRST;

/**
 * Freezes every outcome that the committed rules have decided by themselves (@4). The worker runs it. Tasks where somebody still
 * has to act are left alone; reviewers can act on them until the time for that ends. Each call continues after the last task of the
 * call before and starts over at the end, so tasks that wait for somebody never keep others from their turn. Returns the tasks frozen.
 */
export async function freezeEstablished(pool: Pool, limit = 100) {
  const { rows } = await pool.query<{ id: string }>(`SELECT t.id FROM vector_competitive_tasks t JOIN vector_competitive_manifests m ON m.task_id = t.id
    WHERE t.state = 'committed' AND convert_from(m.content, 'UTF8')::jsonb->'policies'->'settlement'->>'id' = $1
      AND NOT EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = t.id)
      AND (SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) = 1
      AND ${challengeClosed}
    ORDER BY t.id <= $3::uuid, t.id LIMIT $2`, [STANDING_SETTLEMENT_POLICY, limit, freezeCursor]);
  freezeCursor = rows.at(-1)?.id ?? FIRST;
  const frozenTasks: string[] = [];
  let failure: unknown;
  for (const { id } of rows) {
    try {
      await processTransaction(id, async (client, chain) => {
        const task = await marketTask(client, id);
        if (task.resolved) return;
        const { stage, now, challengeEnd, observation } = await reviewClock(client, task, chain);
        if (now < challengeEnd || stage === "unresolved") return;
        const document = await establishedOutcome(client, task, { stage, now });
        // After a restore from a backup the chain can know more: an outcome was announced that these records do not lead to any more.
        if (observation.readyAt && await recordsLost(client, task.profile.chainId, announcedAt(observation.readyAt))
          && !(await client.query("SELECT FROM vector_competitive_settlement_receipts WHERE task_id = $1 AND event = 'proposed' AND content->>'resolutionHash' = $2", [id, sha256(canonicalJson(document))])).rowCount) return;
        await baseline(client, task, true, { stage, now });
        await freeze(client, task, document, { id: RULES_ACTOR });
        frozenTasks.push(id);
      });
    } catch (error) {
      // 409: something is still open. 503: the chain is unavailable; the next pass tries again.
      // Anything else is a defect: report it, but only after the other tasks had their turn.
      if (!(error instanceof PilotError) || ![409, 503].includes(error.status)) failure ??= error;
    }
  }
  if (failure) throw failure;
  return frozenTasks;
}

/** When an outcome that can be executed from `readyAt` on was announced. */
const announcedAt = (readyAt: bigint) => readyAt - BigInt(PROPOSAL_HOURS * 3600);
/** Settled tasks whose records do not lead to what the contract settled on. Nothing about them changes any more. */
const unrecoverable = new Set<string>();

/**
 * Records an outcome again that was lost in a restore from a backup, where the contract has settled since: only if the remaining
 * records still lead to exactly the document whose fingerprint the contract settled on. The worker runs it. Returns the tasks.
 */
export async function recoverOutcomes(pool: Pool) {
  const { rows } = await pool.query<{ id: string; hash: string; readyAt: string | null }>(`SELECT s.task_id AS id, s.content->>'resolutionHash' AS hash,
      (SELECT max((p.content->>'readyAt')::bigint)::text FROM vector_competitive_settlement_receipts p WHERE p.task_id = s.task_id AND p.event = 'proposed') AS "readyAt"
    FROM vector_competitive_settlement_receipts s WHERE EXISTS (SELECT FROM vector_restores) AND s.event IN ('paid', 'refunded', 'unresolved-refunded')
      AND NOT EXISTS (SELECT FROM vector_competitive_resolutions r WHERE r.task_id = s.task_id) AND s.task_id <> ALL($1::uuid[]) ORDER BY s.task_id LIMIT 100`, [[...unrecoverable]]);
  const recovered: string[] = [];
  for (const { id, hash, readyAt } of rows) {
    await processTransaction(id, async (client, chain) => {
      const task = await marketTask(client, id);
      if (task.resolved) return;
      const { now } = await reviewClock(client, task, chain, false);
      // A reviewer's choice and words are part of the document. They cannot be derived.
      const derivable = laneOf(task.policies) === "objective" || standingTerms(task.policies) !== null;
      for (const at of derivable ? [...(readyAt ? [announcedAt(BigInt(readyAt))] : []), now] : []) {
        const clock = { stage: stageAt(task.draft, at), now: at };
        const document = await establishedOutcome(client, task, clock).catch((error: unknown) => { if (error instanceof PilotError && error.status === 409) return null; throw error; });
        if (!document || sha256(canonicalJson(document)) !== hash) continue;
        await baseline(client, task, true, clock);
        await freeze(client, task, document, { id: RULES_ACTOR });
        recovered.push(id);
        return;
      }
      unrecoverable.add(id);
    }).catch((error: unknown) => { if (!(error instanceof PilotError)) throw error; });
  }
  return recovered;
}
