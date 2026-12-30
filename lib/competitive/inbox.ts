/**
 * Everything that waits for one account, as one list: what can be done, on which task, in which role, and until when. People
 * see it in the Workspace, agents read the same list over the API, the CLI and MCP.
 *
 * It is computed from what is recorded now, by the rules that the actions themselves check, and never asks the chain. It is
 * advisory: every action checks permissions and the chain's own time again.
 */
import type { PoolClient } from "pg";
import { hasReviewerGrant } from "./identity.ts";
import { MAX_ROUNDS } from "./jobs.ts";
import { chainTimes, stageAt, stageEnd, type ReviewStage } from "./lifecycle.ts";
import { activeReservation, extendedUntil } from "./marketplace.ts";
import { marketColumns, marketTables, type MarketTask } from "./funding.ts";
import { CHALLENGE_LAPSE_HOURS, participationLimits, standingTerms } from "./policies.ts";
import { disclosure, openReview, type Viewer } from "./review.ts";
import { entryState } from "./revisions.ts";
import { recentRestore } from "./restores.ts";
import { chainState, recordedObservation, type ChainState } from "./settlement.ts";
import { transaction } from "./service.ts";
import { lifecycleColumns, lifecycleOf, rewardDisplay, type LifecycleRow } from "./status.ts";
import { linkedWallet, noWallet } from "./wallet.ts";

export type InboxRole = "sponsor" | "participant" | "reviewer";
export type InboxAction = "commit" | "fund" | "replace-reviewer" | "abandon" | "choose-participant" | "judge" | "choose-winner" | "answer-challenges" | "pay-now" | "sign-payment"
  | "submit" | "resubmit" | "retry-check" | "challenge" | "accept-appointment" | "rule" | "finalize" | "sign-settlement" | "send-transaction";

export interface InboxItem {
  taskId: string;
  title: string;
  role: InboxRole;
  action: InboxAction;
  /** What to do, in a few words. */
  label: string;
  /** Why, and what happens without it. */
  text: string;
  /** When it stops being possible, or null. */
  due: string | null;
  /** False for something this account may do, but that nobody waits for. */
  expected: boolean;
  submissionId?: string;
  reward: ReturnType<typeof rewardDisplay> | null;
}
type Found = Omit<InboxItem, "taskId" | "title" | "role" | "reward">;

/**
 * What the picture of one agreement needs (lib/app-data/course.ts): its requirements, its places, and how everybody stands. It tells a
 * viewer exactly what the review of the agreement tells them (`disclosure`), and only in short. Whoever may not read the review, because
 * they only hold a place or offered to do the work, gets none here either.
 */
export interface AgreementLine {
  taskId: string;
  deliverables: { name: string; format: string }[];
  selection: { method: string; direction?: string };
  capacity: number;
  availableSlots: number;
  criteria: { id: string; method: string; description: string }[];
  /** What becomes of a submission that the sponsor does not judge in time, and whether a challenge that nobody rules on lapses. */
  rules: { silence: "accepted" | "open" | "reviewer"; lapses: boolean };
  /** The viewer holds a place and has not delivered yet. */
  place: { until: string } | null;
  /** Who offers to do an assigned task and waits for an answer: everybody for the sponsor, one's own offer for a participant. */
  proposals: { id: string; participant: string; own: boolean }[];
  review: {
    stage: ReviewStage; ownSubmission: string | null; criteria: { id: string; method: string }[];
    candidates: { id: string; at: string; eligibility: "eligible" | "ineligible" | "pending"; metric?: number; outcomes: { criterion: string; status: Outcome["status"] }[] }[];
    /** When each participant shown delivered first, by the ID of the latest submission: that is how participants are numbered. */
    revisions: Record<string, { id: string; createdAt: string }[]>;
    nomination: { id: string; superseded: boolean } | null; current: { winner: string | null } | null; resolution: { winner: string | null } | null;
    disputes: { submissionId: string; criterion: string | null; outcome: string | null; lapsed: boolean }[];
  } | null;
}

const TASKS = 100, FINISHED = 40;
const iso = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString();
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const earliest = (...times: string[]) => times.sort()[0];

type Row = MarketTask & LifecycleRow & { accepted: string[]; declined: { id: string; name: string }[]; proposals: number };
type Review = Awaited<ReturnType<typeof openReview>>;
type Outcome = Review["entries"][number]["outcomes"][number];

const SEND: Record<NonNullable<ChainState["next"]>["action"], [label: string, text: string]> = {
  "withdraw-attestor": ["Cancel a wrong announcement", "Somebody announced an outcome that is not the recorded one. The attestor signed its withdrawal, which cancels it. Send that transaction before the announcement can be executed."],
  settle: ["Send the payment", "A reviewer signed the outcome. Anyone can send the transaction that moves the reward, and nobody does it for you."],
  release: ["Send the payment", "The sponsor and the attestor agreed to pay now."],
  execute: ["Send the payment", "The announced outcome has waited long enough."],
  announce: ["Announce the outcome", "The outcome is signed. Send the announcement: 48 hours later the reward can move."],
  "timeout-refund": ["Take the reward back", "Nothing was settled in time. Anyone can send the transaction that returns the reward to the sponsor."],
};

/** The transaction that is due, for whoever loses if nobody sends it. */
function toSend(state: ChainState, stands: "winner" | "sponsor" | "other"): Found[] {
  if (!state.next) return [];
  const { decision, next: { action } } = state;
  const [label, reason] = SEND[action];
  // What the attestor signed, it also sends, if it runs and has ether for the fee.
  const attended = Boolean(state.standing?.attestor && !state.standing.attestorWithdrawn);
  const text = action !== "release" && action !== "execute" ? reason
    : `${reason} ${attended ? "The attestor normally sends the transaction within a minute. If it does not, send it yourself." : "Anyone can send the transaction, and nobody does it for you."}`;
  const mine = action === "withdraw-attestor" || (action === "timeout-refund" ? stands === "sponsor" : stands === (decision === "pay" ? "winner" : "sponsor"));
  if (!mine) return [];
  const due = action === "settle" ? iso(BigInt(state.live!.validUntil)) : action === "withdraw-attestor" ? state.standing?.announced?.readyAt ?? null
    : action === "announce" ? iso(state.settlementEnds) : action === "timeout-refund" ? null : iso(state.fallbackAt);
  return [{ action: "send-transaction", label: ["settle", "execute"].includes(action) && decision !== "pay" ? "Take the reward back" : label, text, due, expected: true }];
}

/** What is open among the sponsor's own criteria, in submissions that nobody has decided. */
function undecided(review: Review) {
  return review.entries.filter(entry => entry.eligibility !== "ineligible" && entry.outcomes.some(outcome => outcome.status === "pending-human-review"));
}

async function forSponsor(client: PoolClient, task: Row, phase: string, stage: ReviewStage, review: Review | null, state: ChainState | null): Promise<Found[]> {
  const { submissionEnd, reviewSeconds, challengeEnd } = chainTimes(task.draft);
  const appointed = [task.draft.primaryReviewerId, task.draft.backupReviewerId].filter((id): id is string => Boolean(id));
  if (phase === "funding-lapsed") return [{ action: "abandon", label: "Close the task", text: "Its deadline passed before the reward was in escrow, so nobody can take part any more.", due: null, expected: false }];
  if (phase === "awaiting-funding" || phase === "funding-unconfirmed") {
    const [refusal] = task.declined;
    if (refusal) return [{ action: "replace-reviewer", label: "Choose another reviewer", due: iso(submissionEnd), expected: true,
      text: `${refusal.name} declined. The agreement names them, so the task cannot open. Copy its terms into a new draft and choose somebody else.` }];
    if (appointed.some(id => !task.accepted.includes(id))) return [];
    return [{ action: "fund", label: "Put the reward in escrow", due: iso(submissionEnd), expected: true,
      text: phase === "awaiting-funding" ? "Nobody can see the task or take part before that." : "Vector does not see a confirmed deposit yet. If you have not sent it, send it now. If you have, there is nothing to do." }];
  }
  if (!review || !state) return [];
  const terms = standingTerms(task.policies);
  const found: Found[] = [];
  if (phase === "open" && task.proposals > 0) {
    found.push({ action: "choose-participant", label: task.proposals === 1 ? "Answer a proposal" : `Choose from ${task.proposals} proposals`, text: "Nobody can start the work before you choose who does it.", due: iso(submissionEnd), expected: true });
  }
  const open = undecided(review);
  if (review.actions.assess && open.length) {
    const otherwise = terms?.silenceAccepts ? "What you leave open counts as accepted when every automatic check passed." : terms?.reviewed === false ? "Without your decision the outcome stays open." : "What you leave open goes to an independent reviewer.";
    found.push({ action: "judge", label: `Judge ${count(open.length, "submission")}`, text: stage === "submission" ? `You can already do this; a participant may still replace their work. ${otherwise}` : otherwise,
      due: iso(submissionEnd + reviewSeconds), expected: stage === "sponsor-review" });
  }
  if (review.actions.nominate && review.entries.some(entry => entry.eligibility !== "ineligible")) {
    found.push({ action: "choose-winner", label: "Choose the winner", text: "If you do not choose, an independent reviewer does.", due: iso(submissionEnd + reviewSeconds), expected: true });
  }
  const unanswered = review.cases.filter(item => !item.counterargument && !item.outcome).length;
  if (review.actions.counter && unanswered) {
    found.push({ action: "answer-challenges", label: `Answer ${count(unanswered, "challenge")}`, text: "Give your side before the challenge is decided.", due: iso(challengeEnd), expected: true });
  }
  if (review.actions.release && !state.standing?.releaseRequested && !state.next) {
    found.push({ action: "pay-now", label: "Pay the accepted work now", text: "Otherwise it is paid after the challenge window and the wait that follows it.", due: null, expected: false });
  }
  if (state.standing?.sponsorCanAnnounce) {
    found.push({ action: "sign-payment", label: "Sign the payment", text: "The outcome is final. If neither you nor a reviewer signs in time, the reward returns to you and the winner is not paid.", due: iso(state.settlementEnds), expected: true });
  }
  return [...found, ...toSend(state, "sponsor")];
}

async function forParticipant(client: PoolClient, task: Row, actorId: string, phase: string, stage: ReviewStage, review: Review | null, state: ChainState | null): Promise<Found[]> {
  const deadline = new Date(task.draft.submissionDeadline!).toISOString();
  const found: Found[] = [];
  const reservation = phase === "open" ? await activeReservation(client, task.id, actorId) : null;
  if (reservation?.state === "active") {
    const longer = extendedUntil(task, reservation);
    found.push({ action: "submit", label: "Submit your work", due: earliest(reservation.expiresAt.toISOString(), deadline), expected: true,
      text: `Your place is held until then.${longer ? " You can extend it if you need longer." : ""}` });
  }
  const entry = review && await entryState(client, task, actorId);
  if (!entry || !state) return found;
  const { submissionId } = entry;
  const own = review.entries.find(item => item.id === submissionId);
  if (phase === "open" && entry.canRevise) {
    const { rows: [request] } = await client.query("SELECT FROM vector_change_requests WHERE submission_id = $1", [submissionId]) as { rows: object[] };
    if (request || own?.eligibility === "ineligible") {
      found.push({ action: "resubmit", label: request ? "Make the requested changes" : "Improve your submission", submissionId, due: deadline, expected: true,
        text: `${request ? "The sponsor wrote what to change." : "It does not meet every requirement."} ${entry.message}` });
    }
  }
  const { rows: [job] } = await client.query<{ status: string; round: number }>("SELECT status, round FROM vector_competitive_jobs WHERE submission_id = $1", [submissionId]);
  if (!review.record && job?.status === "unresolved" && job.round < MAX_ROUNDS && !own?.outcomes.some(outcome => outcome.status === "unresolved")) {
    found.push({ action: "retry-check", label: "Ask for the checks to run again", submissionId, due: null, expected: true, text: "They could not finish because of a technical problem. This does not count against your work." });
  }
  const winner = review.initial?.document.winner ?? null;
  const contested = review.cases.some(item => item.actorId === actorId);
  if (review.actions.challenge && !contested && own && (own.eligibility === "ineligible" || (winner !== null && winner !== submissionId))) {
    found.push({ action: "challenge", label: "Challenge the result, if it is wrong", submissionId, due: iso(chainTimes(task.draft).challengeEnd), expected: false,
      text: `${own.eligibility === "ineligible" ? "Your submission does not count as meeting every requirement." : "Another submission is ahead of yours."} After this window the result can no longer be contested.` });
  }
  return [...found, ...toSend(state, own && own.payoutAddress === state.recipient ? "winner" : "other")];
}

async function forReviewer(client: PoolClient, task: Row, actorId: string, phase: string, stage: ReviewStage, review: Review | null, state: ChainState | null): Promise<Found[]> {
  if (!task.accepted.includes(actorId)) {
    if (phase !== "awaiting-funding" || task.declined.some(item => item.id === actorId)) return [];
    const missing = (await linkedWallet(client, actorId)) ? "" : ` ${(await noWallet(client, actorId)).message}`;
    return [{ action: "accept-appointment", label: "Accept or decline to review", due: iso(chainTimes(task.draft).submissionEnd), expected: true,
      text: `Read the agreement first. The task cannot open before every reviewer has accepted.${missing}` }];
  }
  if (!review || !state) return [];
  const announced = state.standing?.announced;
  // The records of the decision are lost (restores.ts), so nothing that seems open here still is.
  if (announced?.recordsLost) return toSend(state, "other");
  const terms = standingTerms(task.policies);
  // Before the first reviewer's turn starts, what is due is due at its end.
  const turn = stageEnd(task.draft, stage === "challenge" ? "primary" : stage);
  const due = turn === null ? null : iso(stage === "recovery-backup" ? state.settlementEnds : turn);
  const found: Found[] = [];
  if (review.actions.rule) {
    const lapse = iso(chainTimes(task.draft).challengeEnd + BigInt(CHALLENGE_LAPSE_HOURS * 3600));
    found.push({ action: "rule", label: `Rule on ${count(review.open.length, "challenge")}`, due: terms && due ? earliest(due, lapse) : due, expected: true,
      text: terms ? "A challenge that nobody rules on lapses, and the contested result then stands." : "The outcome waits for your ruling." });
  }
  const open = undecided(review);
  if (review.actions.assessIndependently && open.length) {
    found.push({ action: "judge", label: `Decide what the sponsor left open in ${count(open.length, "submission")}`, text: "The outcome waits for it.", due, expected: true });
  }
  if (review.actions.finalize) {
    // Outcomes that follow from the records are frozen by the platform (@4). A choice between submissions needs a person.
    if (review.choosing) found.push({ action: "choose-winner", label: "Choose the winner", text: "The sponsor made no choice that stands. Without yours the reward goes back to the sponsor.", due, expected: true });
    else if (!terms) found.push({ action: "finalize", label: "Make the outcome final", text: "Nothing is open any more. It can be signed after that.", due, expected: true });
  }
  if (review.actions.sign && !state.live) {
    const wrong = Boolean(announced && !announced.matches);
    const alone = !terms || state.standing?.proposer === null;
    if (wrong || alone || state.standing?.proposer?.role === "sponsor") {
      found.push({ action: "sign-settlement", label: "Sign the payment", due: wrong ? announced!.readyAt : review.lane === "objective" ? iso(state.settlementEnds) : due, expected: true,
        text: wrong ? "Somebody announced an outcome that is not the recorded one. Your signature settles the recorded one first."
          : alone ? "The outcome is final. The reward cannot move without a reviewer's signature." : "The outcome is final. You or the sponsor must sign it, or the reward goes back to the sponsor." });
    }
  }
  return [...found, ...toSend(state, "other")];
}

async function lineOf(client: PoolClient, task: Row, { actorId, full, sponsor }: Viewer, stage: ReviewStage, review: Review | null): Promise<AgreementLine> {
  const { rows: [facts] } = await client.query<{ used: number; own: string | null; until: Date | null; proposals: AgreementLine["proposals"]; started: Record<string, string> }>(`SELECT vector_competitive_slots_used($1) AS used,
      (SELECT id FROM vector_competitive_entries WHERE task_id = $1 AND operator_id = $2) AS own,
      (SELECT max(expires_at) FROM vector_competitive_reservations WHERE task_id = $1 AND operator_id = $2 AND state = 'active' AND expires_at > clock_timestamp()) AS until,
      coalesce((SELECT json_agg(json_build_object('id', p.id, 'participant', a.name, 'own', p.operator_id = $2) ORDER BY p.created_at) FROM vector_proposals p JOIN vector_accounts a ON a.id = p.operator_id
        WHERE p.task_id = $1 AND p.state = 'open' AND ($3 OR p.operator_id = $2)), '[]') AS proposals,
      coalesce((SELECT json_object_agg(id, created_at) FROM vector_competitive_entries WHERE task_id = $1), '{}') AS started`, [task.id, actorId, sponsor]);
  const criteria = task.draft.criteria!.map(({ id, method, description }) => ({ id, method, description }));
  const shown = review && (full || facts.own) ? disclosure(review, stage, { full, own: facts.own, actorId }) : null;
  const winner = (outcome: { winner: string | null } | null) => outcome && { winner: outcome.winner };
  const { method, direction } = task.draft.selection!, terms = standingTerms(task.policies);
  return { taskId: task.id, rules: { silence: terms?.silenceAccepts ? "accepted" : terms?.reviewed === false ? "open" : "reviewer", lapses: Boolean(terms) }, deliverables: task.draft.deliverables!.map(({ name, format }) => ({ name, format })), selection: { method, ...(direction ? { direction } : {}) }, capacity: task.draft.capacity!, availableSlots: Math.max(0, task.draft.capacity! - facts.used), criteria, place: facts.until && { until: facts.until.toISOString() }, proposals: facts.proposals,
    review: shown && { stage, ownSubmission: facts.own, criteria: criteria.map(({ id, method }) => ({ id, method })),
      candidates: shown.candidates.map(({ id, at, eligibility, metric, outcomes }) => ({ id, at, eligibility, ...(metric === undefined ? {} : { metric }), outcomes: outcomes.map(({ criterion, status }) => ({ criterion, status })) })),
      revisions: Object.fromEntries(shown.candidates.map(({ id }) => [id, [{ id, createdAt: new Date(facts.started[id]).toISOString() }]])),
      nomination: shown.nomination && { id: shown.nomination.id, superseded: shown.nomination.superseded }, current: winner(shown.current), resolution: winner(shown.resolution),
      disputes: shown.disputes.map(({ submissionId, criterion, outcome, lapsed }) => ({ submissionId, criterion, outcome: outcome ?? null, lapsed })) } };
}

/**
 * Without a browser session (`human` false) an account acts as a participant only, so that is all it is told. `lines`: also what the picture
 * of every agreement needs, for the people who look at them. That covers what runs, and the newest that are over.
 */
export function inbox(token: string, human: boolean, lines = false) {
  return transaction(token, async (client, actor, accounts) => {
    const reviews = human && hasReviewerGrant(accounts, actor.id);
    const tasks = async (over: boolean, limit: number) => (await client.query<Row>(`SELECT ${marketColumns}, ${lifecycleColumns},
        coalesce((SELECT array_agg(a.user_id) FROM vector_competitive_appointments a WHERE a.task_id = t.id), '{}') AS accepted,
        coalesce((SELECT json_agg(json_build_object('id', d.user_id, 'name', p.name) ORDER BY d.declined_at) FROM vector_appointment_refusals d JOIN vector_accounts p ON p.id = d.user_id
          WHERE d.task_id = t.id AND NOT EXISTS (SELECT FROM vector_competitive_appointments a WHERE a.task_id = d.task_id AND a.user_id = d.user_id)), '[]') AS declined,
        CASE WHEN t.owner_id = $1 AND vector_competitive_slots_used(t.id) = 0 THEN (SELECT count(*)::int FROM vector_proposals p WHERE p.task_id = t.id AND p.state = 'open') ELSE 0 END AS proposals
      FROM ${marketTables} WHERE t.state = 'committed'
        AND (coalesce((SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1), 0) >= 2) = $4
        AND (($2 AND t.owner_id = $1) OR ($3 AND $1 IN (t.draft->>'primaryReviewerId', t.draft->>'backupReviewerId'))
          OR EXISTS (SELECT FROM vector_competitive_reservations r WHERE r.task_id = t.id AND r.operator_id = $1 AND (r.state = 'consumed' OR (r.state = 'active' AND r.expires_at > clock_timestamp())))
          OR ($5 AND EXISTS (SELECT FROM vector_proposals p WHERE p.task_id = t.id AND p.operator_id = $1 AND p.state = 'open')))
      ORDER BY t.created_at DESC, t.id LIMIT ${limit}`, [actor.id, human, reviews, over, lines])).rows;
    const rows = await tasks(false, TASKS + 1);
    const items: InboxItem[] = [], drawn: AgreementLine[] = [];
    for (const task of [...rows.slice(0, TASKS), ...(lines ? await tasks(true, FINISHED) : [])]) {
      const { phase, reward } = lifecycleOf(task);
      const role: InboxRole = task.ownerId === actor.id ? "sponsor" : reviews && [task.draft.primaryReviewerId, task.draft.backupReviewerId].includes(actor.id) ? "reviewer" : "participant";
      const observation = await recordedObservation(client, task, task);
      const viewer: Viewer = { actorId: actor.id, sponsor: role === "sponsor", full: role === "sponsor" || (role === "reviewer" && task.accepted.includes(actor.id)), participates: role === "participant" };
      let review: Review | null = null;
      let state: ChainState | null = null;
      let stage: ReviewStage = "submission";
      if (observation) {
        stage = stageAt(task.draft, observation.timestamp, observation);
        review = await openReview(client, task, viewer, { stage, now: observation.timestamp }, observation.status, Boolean(observation.attestorRetired));
        state = await chainState(client, task, review.record, observation);
      }
      if (lines) drawn.push(await lineOf(client, task, viewer, stage, review));
      if (["paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(phase)) continue;
      const found = role === "sponsor" ? await forSponsor(client, task, phase, stage, review, state)
        : role === "reviewer" ? await forReviewer(client, task, actor.id, phase, stage, review, state) : await forParticipant(client, task, actor.id, phase, stage, review, state);
      items.push(...found.map(item => ({ taskId: task.id, title: task.draft.title!, role, ...item, reward })));
    }
    if (human) {
      const { rows: drafts } = await client.query<{ id: string; title: string | null; rewardAtomic: string | null }>(`SELECT t.id, t.draft->>'title' AS title, t.draft->>'rewardAtomic' AS "rewardAtomic"
        FROM vector_competitive_tasks t WHERE t.owner_id = $1 AND t.state = 'draft' ORDER BY t.created_at DESC LIMIT 20`, [actor.id]);
      items.push(...drafts.map((draft): InboxItem => ({ taskId: draft.id, title: draft.title || "Untitled draft", role: "sponsor", action: "commit", label: "Finish the draft", text: "Nobody sees this task before you commit it and put its reward in escrow.",
        due: null, expected: false, reward: draft.rewardAtomic ? rewardDisplay(draft.rewardAtomic) : null })));
    }
    // What is expected first, and there what ends soonest. Without an end: last. Compared by character, because a collation puts "~" before digits.
    const byText = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
    items.sort((a, b) => Number(b.expected) - Number(a.expected) || byText(a.due ?? "~", b.due ?? "~") || byText(a.taskId, b.taskId));
    return { items, /** More than ${TASKS} tasks are running; only the newest were looked at. */ incomplete: rows.length > TASKS, /** Set for two weeks after the server was restored from a backup. */ restored: await recentRestore(client), ...(lines ? { lines: drawn } : {}) };
  // It says how submissions were judged and where the reward is, as reviews and settlements do.
  }, "submissions:read");
}
