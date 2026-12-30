/**
 * The agreements of one account as the workspace lists them: what each one is, where it stands in one sentence, its course, and what waits
 * for the viewer. Everything comes from what the server says now. An account has no role: in each agreement it is what it is there.
 */
import type { Phase } from "../competitive/lifecycle.ts";
import { courseOf, stageOf, type Course, type StageKey } from "./course.ts";
import { fundsOf, type Funds } from "./funds.ts";
import type { AgreementLine, Inbox, InboxItem, Lifecycle, ParticipationEntry, ReviewerAppointment, ReviewerOption, RewardDisplay, SentProposal, SponsoredTaskSummary, TaskRole, TokenDisplayConfig, WorkRecord } from "./types";
import { article, count, day, lower, noun } from "./words.ts";

export interface Lists {
  tasks: SponsoredTaskSummary[]; reservations: ParticipationEntry[]; proposals: SentProposal[]; appointments: ReviewerAppointment[]; inbox: Inbox;
  record: WorkRecord;
  /** What this deployment offers to somebody who writes an agreement. */
  terms: { attestor: string | null; reviewers: ReviewerOption[]; settlementReady: boolean; token: TokenDisplayConfig };
}
export interface Row {
  id: string; title: string; role: TaskRole; phase: Phase;
  /** `over`: nothing can happen in it any more, or not for this account. */
  group: "draft" | "running" | "over";
  seal: string | null; reward: RewardDisplay | null; funds: Funds; says: string; course: Course;
  /** What the viewer can do now. The first is the most urgent. */
  items: InboxItem[];
  /** Somebody waits for the viewer. */
  turn: boolean;
  due: string | null;
  /** The dates of the stages, when the agreement has them. */
  dates: { work: string; decision: string; objections: string; payout: string } | null;
  /** How many people wait for an answer of the viewer. */
  people: number;
  /** What the pictures are drawn from. Null for drafts, and for old agreements that the list no longer draws. */
  line: AgreementLine | null;
  /** The viewer's own place, now or earlier. */
  place: ParticipationEntry | null;
}

/** Where in an agreement each action is done. */
const PLACE: Record<string, StageKey> = {
  commit: "terms", fund: "terms", "replace-reviewer": "terms", abandon: "terms", "accept-appointment": "terms", "choose-participant": "work", submit: "work", resubmit: "checks", "retry-check": "checks", judge: "decision", "choose-winner": "decision",
  "answer-challenges": "objections", challenge: "objections", rule: "objections", finalize: "payout", "pay-now": "payout", "sign-payment": "payout", "sign-settlement": "payout", "send-transaction": "payout",
};
const STAGE: Record<StageKey, number> = { terms: 0, work: 1, checks: 2, decision: 3, objections: 4, payout: 5 };
export const placeOf = (item: Pick<InboxItem, "action">): StageKey => PLACE[item.action] ?? "terms";
export const hrefOf = (item: Pick<InboxItem, "action" | "taskId">) => `/agreements/${item.taskId}/${placeOf(item)}`;

const endOf = (life: Lifecycle, stage: string) => life.schedule.find(item => item.stage === stage)?.endsAt ?? null;

interface Known {
  id: string; title: string; role: TaskRole; life: Lifecycle & { reward?: RewardDisplay | null }; seal: string | null;
  task?: SponsoredTaskSummary; place?: ParticipationEntry; offer?: SentProposal; seat?: ReviewerAppointment;
}

/** One entry for every agreement. Somebody can have held a place more than once: what counts is the place that they have or used. */
function known({ tasks, reservations, proposals, appointments }: Pick<Lists, "tasks" | "reservations" | "proposals" | "appointments">): Known[] {
  const found = new Map<string, Known>(), rank = (entry: ParticipationEntry) => entry.submissionId ? 2 : entry.state === "active" ? 1 : 0;
  for (const task of tasks) found.set(task.id, { id: task.id, title: task.title || "Untitled draft", role: "sponsor", life: task.lifecycle, seal: task.manifestHash, task });
  for (const place of reservations) {
    const other = found.get(place.taskId);
    if (other && (!other.place || rank(other.place) >= rank(place))) continue;
    found.set(place.taskId, { id: place.taskId, title: place.title, role: "participant", life: place.lifecycle, seal: place.manifestHash, place });
  }
  // An offer matters until the sponsor's answer turns it into a place.
  for (const offer of proposals) if (!found.has(offer.taskId) && offer.state !== "accepted") found.set(offer.taskId, { id: offer.taskId, title: offer.title, role: "participant", life: offer.lifecycle, seal: offer.manifestHash, offer });
  for (const seat of appointments) if (!found.has(seat.id)) found.set(seat.id, { id: seat.id, title: seat.title, role: "reviewer", life: seat.lifecycle, seal: seat.manifestHash, seat });
  return [...found.values()];
}

/** Ended for this account, although the agreement itself may go on. */
const gone = ({ place, offer, seat, life }: Known) => Boolean((place && !place.submissionId && place.state !== "active") || (offer && (offer.state !== "open" || life.phase !== "open"))
  || (seat?.declined && ["awaiting-funding", "funding-lapsed"].includes(life.phase)));

/** Where an agreement stands, in one sentence for this viewer. */
function says(entry: Known, line: AgreementLine | null, items: InboxItem[], now: number): string {
  const { life, role, place, offer, seat } = entry, { phase } = life, [one, many] = noun(line?.deliverables), review = line?.review ?? null, first = items.find(item => item.expected);
  const until = (iso: string | null | undefined) => iso ? ` until ${day(iso, now)}` : "", by = (iso: string | null | undefined) => iso ? ` by ${day(iso, now)}` : "";
  const decides = endOf(life, "sponsor-review"), objects = endOf(life, "challenge"), closes = endOf(life, "submission"), next = life.nextDeadline;
  const contested = review?.disputes.filter(item => !item.outcome && !item.lapsed).length ?? 0, back = role === "sponsor" ? "came back to you" : "went back to the sponsor";
  const act = (item: InboxItem) => `${item.label.replace(/\.$/, "")}${by(item.due)}.`;

  if (phase === "draft") return "A draft. Nobody else can see it yet.";
  if (phase === "abandoned") return "Withdrawn before it opened.";
  if (phase === "funding-lapsed" && !seat?.declined) return "The deadline passed before the reward was paid in.";
  if (offer) return offer.state === "open" && phase === "open" ? `You offered to do it. The sponsor chooses${by(closes)}.` : "The sponsor did not choose your offer.";
  if (place && !place.submissionId && place.state !== "active") return place.state === "released" ? "You gave your place back." : "Your time ended before you delivered.";
  if (phase === "refunded") return `No delivery met every requirement. The reward ${back}.`;
  if (phase === "unresolved-refunded") return `The checks reached no result. The reward ${back}.`;
  if (phase === "timeout-refunded") return `Nobody settled it in time. The reward ${back}.`;
  if (phase === "paid") return role === "sponsor" ? "Paid. The work is yours to use." : role === "reviewer" ? "Paid to the winner." : place?.outcome === "won" ? "Your work was chosen, and you were paid." : "Another delivery was chosen.";

  if (role === "sponsor") {
    if (phase === "awaiting-funding") return first?.action === "fund" ? "Fixed. It opens when you pay the reward in." : first ? "A reviewer declined, so it cannot open like this." : "Fixed. It opens when the reviewers accept and the reward is paid in.";
    if (phase === "funding-unconfirmed") return "Vector has not seen a confirmed deposit yet.";
    if (phase === "resolution-overdue") return "Nobody settled it in time. You can take the reward back.";
    const entries = review?.candidates ?? [], failed = entries.filter(item => item.eligibility === "ineligible").length, waiting = entries.filter(item => item.eligibility === "pending").length;
    const free = line ? `${count(line.availableSlots, "place is", "places are")} free` : "";
    if (phase === "open") {
      const offers = line?.proposals.length ?? 0;
      if (offers) return `${count(offers, "person wants", "people want")} to do it. Nobody can start before you choose.`;
      if (!entries.length) return line && line.availableSlots === line.capacity ? `Open. Nobody has started, and ${lower(free)}.` : `Somebody works on it.${free && line!.availableSlots ? ` ${free}.` : ""}`;
      if (failed === entries.length) return `${count(entries.length, `${one} is`, `${many} are`)} in and ${entries.length === 1 ? "fails" : "all fail"} a check. ${free}.`;
      const results = entries.flatMap(item => item.metric === undefined ? [] : [item.metric]);
      if (line!.selection.method === "best-measured" && results.length) return `Best result so far: ${(line!.selection.direction === "max" ? Math.max(...results) : Math.min(...results)).toLocaleString("en-GB")}. ${free}.`;
      return `${count(entries.length, `${one} is`, `${many} are`)} in. ${free}.`;
    }
    if (phase === "sponsor-review") return !entries.length ? "Nobody delivered in time." : review?.nomination && !review.nomination.superseded ? `You chose the winner. Others can object${until(objects)}.`
      : waiting ? `${count(waiting, `${one} waits`, `${many} wait`)} for your decision${until(decides)}.` : items.some(item => item.action === "choose-winner") ? `Everything is judged. Choose the winner${by(decides)}.` : `Your time to decide ends ${day(decides ?? next ?? new Date(now).toISOString(), now)}.`;
    if (first) return act(first);
    if (phase === "challenge") return contested ? `A participant objects. A reviewer rules after ${objects ? day(objects, now) : "this window"}.` : `Participants can object to the result${until(objects)}.`;
    if (phase === "resolved") return "The outcome is final. The payment has not been sent yet.";
    if (phase === "announced") return `The outcome is announced. The money can move from ${next ? day(next, now) : "then on"}.`;
    return contested ? `A participant objects. A reviewer rules${by(next)}.` : `The outcome waits for a reviewer${until(next)}.`;
  }

  if (role === "participant") {
    if (place && !place.submissionId) return `${place.agent ? `Your agent ${place.agent} holds a place` : "Your place is held"}. Deliver${by(place.expiresAt)}.`;
    const own = review?.candidates.find(item => item.id === review.ownSubmission), broken = own?.outcomes.filter(item => item.status === "failed").length ?? 0;
    if (place?.verification === "queued" || place?.verification === "running") return "Your work is in. Vector checks it now.";
    if (place?.verification === "unresolved" && !own?.outcomes.some(item => item.status === "failed")) return "A check could not finish. That does not count against you.";
    if (phase === "open") return place?.changesRequested ? `The sponsor asks for changes. Deliver again${by(closes)}.` : broken ? `Your ${one} fails ${lower(count(broken, "check"))}.${items.some(item => item.action === "resubmit") ? " You can send another version." : ""}` : `Delivered${place?.agent ? ` by your agent ${place.agent}` : ""}. The work ends ${closes ? day(closes, now) : "soon"}.`;
    if (phase === "sponsor-review") return broken ? `Your ${one} does not meet every requirement.` : `Delivered. The sponsor decides${by(decides)}.`;
    if (first) return act(first);
    const ahead = (review?.resolution ?? review?.current)?.winner ?? null, mine = ahead !== null && ahead === review?.ownSubmission;
    if (phase === "challenge") return contested ? `You objected. A reviewer rules after ${objects ? day(objects, now) : "this window"}.` : mine ? `Your ${one} is ahead. Others can object${until(objects)}.` : `${own?.eligibility === "ineligible" ? `Your ${one} was turned down.` : ahead ? `Another ${one} is ahead of yours.` : "The result is open."} You can object${until(objects)}.`;
    if (phase === "resolved") return mine ? "Your work was chosen. The payment has not been sent yet." : "The outcome is final. Your work was not chosen.";
    if (phase === "announced") return mine ? `Your work was chosen. The money can move from ${next ? day(next, now) : "then on"}.` : "The outcome is announced. Your work was not chosen.";
    if (phase === "resolution-overdue") return "Nobody settled it in time. The reward can go back to the sponsor.";
    return contested ? `You objected. A reviewer rules${by(next)}.` : `The outcome waits for a reviewer${until(next)}.`;
  }

  if (phase === "awaiting-funding" || phase === "funding-unconfirmed") return seat?.declined ? "You declined." : seat?.accepted ? "You accepted. It opens when the reward is in escrow." : "You are asked to review it. It cannot open before you answer.";
  if (seat?.declined && !seat.accepted) return "You declined.";
  if (first?.action === "rule") return `${count(contested || 1, "objection waits", "objections wait")} for your ruling${until(first.due)}.`;
  if (first) return act(first);
  const turn = endOf(life, seat?.role === "backup" ? "primary" : "challenge");
  if (phase === "resolved") return "The outcome is final. The payment has not been sent yet.";
  if (phase === "announced") return `The outcome is announced. The money can move from ${next ? day(next, now) : "then on"}.`;
  if (phase === "resolution-overdue") return "Nobody settled it in time. The reward can go back to the sponsor.";
  // The stage counts, and not the clock of this computer: from the end of the objections on it is the first reviewer's own turn.
  const early = seat?.role === "backup" || ["open", "sponsor-review", "challenge"].includes(phase);
  if (early && turn && Date.parse(turn) > now) return `${phase === "open" ? "Open." : phase === "sponsor-review" ? `The sponsor decides${by(decides)}.` : phase === "challenge" ? `Participants can object${until(objects)}.` : "The first reviewer's turn."} Your turn starts ${day(turn, now)}, if you are needed.`;
  return "Nothing waits for you here.";
}

/** How many people wait for this answer. */
const waitingPeople = (item: InboxItem | undefined, line: AgreementLine | null) => !item ? 0 : item.action === "choose-participant" ? line?.proposals.length ?? 1 : ["judge", "choose-winner"].includes(item.action) ? line?.review?.candidates.length ?? 1
  : ["accept-appointment", "rule", "answer-challenges", "resubmit", "submit"].includes(item.action) ? 1 : 0;

export function rowsOf(lists: Pick<Lists, "tasks" | "reservations" | "proposals" | "appointments" | "inbox">, now: number): Row[] {
  const lines = new Map((lists.inbox.lines ?? []).map(line => [line.taskId, line])), items = new Map<string, InboxItem[]>();
  for (const item of lists.inbox.items) items.set(item.taskId, [...items.get(item.taskId) ?? [], item]);
  return inOrder(known(lists).map((entry): Row => {
    const { life } = entry, line = lines.get(entry.id) ?? null, own = items.get(entry.id) ?? [], first = own.find(item => item.expected), over = life.terminal || gone(entry), acts = first ?? own[0];
    const course = !line && life.phase !== "draft" ? { lanes: [], needs: [], terms: "open" as const, turn: null, now: stageOf(life.phase) }
      : courseOf({ terms: line, review: line?.review, phase: life.phase, proposals: line?.proposals, place: Boolean(line?.place), turn: first ? STAGE[placeOf(first)] : null });
    const dates = life.phase === "draft" || !life.schedule.length ? null : { work: endOf(life, "submission") ?? "", decision: endOf(life, "sponsor-review") ?? "", objections: endOf(life, "challenge") ?? "",
      payout: life.phase === "announced" && life.nextDeadline ? life.nextDeadline : (line?.review?.disputes.length || life.phase === "primary-review" ? endOf(life, "primary") : endOf(life, "challenge")) ?? "" };
    return { id: entry.id, title: entry.title, role: entry.role, phase: life.phase, group: life.phase === "draft" ? "draft" : over ? "over" : "running", seal: entry.seal, reward: life.reward ?? null, funds: fundsOf(life), says: says(entry, line, own, now), course,
      items: own, turn: Boolean(first), due: acts?.due ?? null, dates, people: waitingPeople(first, line), line, place: entry.place ?? null };
  }), now);
}

const DAY = 86_400_000;
/** What waits for this account first, then what runs, then drafts, and at the end what is over. */
export function inOrder(rows: Row[], now: number): Row[] {
  const rank = (row: Row) => row.group === "over" ? 4 : row.group === "draft" ? 3 : row.turn ? 0 : 1, soon = (row: Row) => row.due && Date.parse(row.due) - now < DAY ? 0 : 1;
  return [...rows].sort((a, b) => rank(a) - rank(b) || (rank(a) ? 0 : soon(a) - soon(b) || b.people - a.people) || (nextDate(a, now) ?? "9").localeCompare(nextDate(b, now) ?? "9"));
}

/** The dates that still lie ahead, from the stage in which the agreement is. */
export function ahead(row: Row, now: number) {
  if (!row.dates || row.group !== "running") return [];
  const ruling = row.course.lanes.some(lane => lane.signs[4] === "contested"), dates = row.dates;
  return ([["work", 1, "work ends"], ["decision", 3, "decision"], ["objections", 4, "objections end"], ["payout", 5, ruling ? "ruling" : "payout"]] as const)
    .filter(([key, stage], at, all) => stage >= row.course.now && !(stage === 4 && ruling) && (at === 0 || dates[key] !== dates[all[at - 1][0]]))
    .map(([key, stage, text]) => ({ stage, says: text, iso: dates[key] })).filter(item => item.iso && Date.parse(item.iso) > now);
}
/** The next date of an agreement: until when somebody has to act, or a period stays open. */
export const nextDate = (row: Row, now: number) => row.due ?? ahead(row, now)[0]?.iso ?? null;

/** What the viewer does next in an agreement, as a button says it. */
export function verbOf(item: InboxItem, line?: Pick<AgreementLine, "deliverables" | "review"> | null, asked?: boolean): string {
  const [one, many] = noun(line?.deliverables), compare = (line?.review?.candidates.length ?? 2) > 1 ? `Compare the ${many}` : `Look at the ${one}`;
  return ({ commit: "Go on writing", fund: "Pay the reward in", "replace-reviewer": "Choose another reviewer", abandon: "Close it", "accept-appointment": "Read the terms", "choose-participant": "Read the offers", submit: "Start the work", resubmit: asked ? "See what to change" : "See what failed",
    "retry-check": "Run the checks again", judge: compare, "choose-winner": compare, "answer-challenges": "Answer the objection", challenge: "Look at the result", rule: "Open the case", finalize: "Make it final", "pay-now": "Pay it now",
    "sign-payment": "Sign the payment", "sign-settlement": "Sign the outcome", "send-transaction": item.label } as Record<string, string>)[item.action] ?? `Open ${article(one)}`;
}
