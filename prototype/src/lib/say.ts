import type { RewardDisplay } from "@/lib/app-data/types";
import { now, type Person, type State, type Terms } from "../data";
import { courseOf, type Course } from "./course";
import { invented } from "./many";

const DAY = 86_400_000;
const words = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
/** "Three designs", or "14 designs" from ten on. */
export const count = (value: number, one: string, more = `${one}s`) => `${words[value] ?? value} ${value === 1 ? one : more}`;
export const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

const format = (options: Intl.DateTimeFormatOptions) => { const each = new Intl.DateTimeFormat("en-GB", options); return (iso: string) => each.format(new Date(iso)); };
export const date = format({ day: "numeric", month: "long" }), shortDate = format({ day: "numeric", month: "short" }), time = format({ hour: "2-digit", minute: "2-digit" });
const weekday = format({ weekday: "long", day: "numeric", month: "long" });
const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);
/** A date as people say it: "today at 20:24", "tomorrow at 20:24", "Friday 1 January". */
export function day(iso: string) {
  const away = Math.round((midnight(Date.parse(iso)) - midnight(now)) / DAY);
  return away === 0 ? `today at ${time(iso)}` : away === 1 ? `tomorrow at ${time(iso)}` : away === -1 ? `yesterday at ${time(iso)}` : away > 0 && away < 8 ? weekday(iso) : date(iso);
}
export const full = (iso: string) => `${weekday(iso)}, ${time(iso)}`;
export const money = (reward: RewardDisplay) => reward.display.replace(` ${reward.symbol}`, "");

const NOUNS = new Set(["design", "page", "report", "guide", "summary", "plan", "text"]);
/** What people deliver, in the word of the agreement: a design, a page, a report. */
export function noun(terms: Terms | undefined): [string, string] {
  const first = terms?.deliverables?.[0];
  if (!first) return ["delivery", "deliveries"];
  if (first.format === "change-set") return ["change", "changes"];
  const stem = first.name.replace(/\..*$/, "").toLowerCase();
  return NOUNS.has(stem) ? [stem, stem === "summary" ? "summaries" : `${stem}s`] : ["delivery", "deliveries"];
}

export interface Dates { opened: string; work: string; decision: string; objections: string; payout: string }
export interface Row { id: string; seal: string | null; dates: Dates | null; /** An invented agreement that only fills the list. */ invented?: boolean; title: string; role: "sponsor" | "participant" | "reviewer"; phase: string; reward: RewardDisplay | null; funds: string; says: string; course: Course; turn: boolean; due: string | null }

const TURNS: Record<string, number> = { "choose-participant": 1, judge: 3, "choose-winner": 3, commit: 0, resubmit: 2, rule: 4, "accept-appointment": 0 };
const endOf = (schedule: { stage: string; endsAt: string }[], stage: string) => schedule.find(item => item.stage === stage)?.endsAt ?? null;

/** What somebody is in one agreement. There is no role for the whole account. */
export const roleOf = (person: Person, { places, offers }: Pick<State, "places" | "offers">, id: string): Row["role"] | null => person.tasks.some(item => item.id === id) ? "sponsor" : person.appointments.some(item => item.id === id) ? "reviewer"
  : person.participation.reservations.some(item => item.taskId === id) || person.participation.proposals.some(item => item.taskId === id) || places.includes(id) || id in offers ? "participant" : null;

const holdFor = (terms: Terms) => terms.policies!.participation.reservationSeconds ?? 1800;
/** How long a place is kept for one person, and until when if it was taken now. */
export const holds = (terms: Terms) => holdFor(terms) >= 7200 ? `${holdFor(terms) / 3600} hours` : `${holdFor(terms) / 60} minutes`;
export const heldUntil = (terms: Terms) => new Date(now + holdFor(terms) * 1000).toISOString();

/** One task as a line of the workspace: what it is, where it stands in one sentence, and its course. */
export function rowOf(person: Person, state: State, id: string, role: Row["role"]): Row {
  const terms = person.terms[id], review = person.reviews[id], settlement = person.settlements[id];
  const task = person.tasks.find(item => item.id === id), part = person.participation.reservations.find(item => item.taskId === id);
  const offer = person.participation.proposals.find(item => item.taskId === id), seat = person.appointments.find(item => item.id === id);
  const life = task?.lifecycle ?? part?.lifecycle ?? offer?.lifecycle ?? seat?.lifecycle;
  const phase = life?.phase ?? "open", schedule = life?.schedule ?? terms?.schedule ?? [];
  const place = state.places.includes(id) && !part, sent = id in state.sent, held = place && !sent, offered = Boolean(offer) || id in state.offers;
  const items = person.inbox.filter(item => item.taskId === id), turn = items.length ? TURNS[items[0].action] ?? null : held ? 1 : null;
  const proposals = state.view === "empty" ? [] : person.proposals[id] ?? [], picked = state.picked[id];
  const course = courseOf({ terms: "draft" in (terms ?? {}) ? null : terms ?? null, review, settlement, phase, picked, place, sent, turn,
    proposals: offered ? [{ id: "yours", participant: "Your offer" }] : proposals });
  if (offered) course.lanes.forEach(lane => { lane.yours = true; });
  const [one, many] = noun(terms), delivered = review?.candidates.length ?? 0, failed = review?.candidates.filter(item => item.eligibility === "ineligible").length ?? 0;
  const free = terms?.availableSlots ?? 0, decides = endOf(schedule, "sponsor-review"), rules = endOf(schedule, "primary"), closes = endOf(schedule, "submission");
  const waiting = review?.candidates.filter(item => item.eligibility === "pending").length ?? 0, open = `${count(free, "place is", "places are")} free`;
  const until = (iso: string | null) => iso ? ` until ${day(iso)}` : "", by = (iso: string | null) => iso ? ` by ${day(iso)}` : "";
  const contested = review?.disputes.some(item => !item.outcome && !item.lapsed);
  let says: string;
  if (phase === "draft") says = "A draft. Nobody else can see it yet.";
  else if (phase === "awaiting-funding") says = role === "reviewer" ? id in state.accepted ? state.accepted[id] ? "You accepted. It opens when the reward is in escrow." : "You declined. The sponsor asks somebody else." : "You are asked to review it. It cannot open before you answer."
    : "Fixed. It opens when both reviewers accept and the reward is paid in.";
  else if (phase === "paid") says = "Paid. The work is yours to use.";
  else if (role === "sponsor") says =
    proposals.length ? picked ? `You chose ${proposals.find(item => item.id === picked)!.participant}. They can start now.` : `${count(proposals.length, "person wants", "people want")} to do it. Nobody can start before you choose.`
      : phase === "open" ? !delivered ? `Open. Nobody has started, and ${lower(open)}.` : failed === delivered ? `${count(delivered, `${one} is`, `${many} are`)} in and ${delivered === 1 ? "fails" : "all fail"} a check. ${open}.`
        : terms?.selection.method === "best-measured" ? `Best result so far: ${review!.standings?.[0]?.result.toLocaleString("en-GB")}. ${open}.` : `${count(delivered, `${one} is`, `${many} are`)} in. ${open}.`
        : phase === "sponsor-review" ? state.chosen[id] ? `You chose the winner. Others can object${until(endOf(schedule, "challenge"))}.` : waiting ? `${count(waiting, `${one} waits`, `${many} wait`)} for your decision${until(decides)}.` : `Everything is judged. Choose the winner${by(decides)}.`
          : contested ? `A participant objects. A reviewer rules${by(rules)}.` : `A reviewer decides${by(rules)}.`;
  else if (role === "participant") says =
    offered ? `You offered to do it. The sponsor chooses${by(closes)}.`
      : place ? sent ? "Your work is in. Vector checks it now." : `Your place is held. Deliver within ${holds(terms)}.`
        : review?.candidates.some(item => item.id === review.ownSubmission && item.eligibility === "ineligible") && phase === "open" ? `Your ${one} fails ${lower(count(review.candidates[0].outcomes.filter(item => item.status === "failed").length, "check"))}. You can send another version.`
          : phase === "sponsor-review" ? `Delivered. The sponsor decides${by(decides)}.`
            : phase === "primary-review" ? `${review?.candidates[0]?.eligibility === "eligible" ? "You meet everything. " : ""}A reviewer rules${by(rules)}.` : `Delivered. The task closes${closes ? ` ${day(closes)}` : " soon"}.`;
  else says = phase === "primary-review" ? review?.disputes.every(item => item.outcome) ? "You ruled. The outcome becomes final when the review ends." : `A participant objects to a rejection. You rule${by(rules)}.` : phase === "sponsor-review" ? `The sponsor decides${by(decides)}. You step in only if somebody objects.` : "Open. You step in only if somebody objects.";
  const funds = !life?.reward ? "" : phase === "paid" ? "paid" : phase === "awaiting-funding" ? "not paid in yet" : "in escrow";
  const stage = (name: string) => endOf(schedule, name) ?? "", ruled = review?.disputes.length || phase === "primary-review" ? stage("primary") : stage("challenge");
  const opened = person.settlements[id]?.history?.at(-1)?.observedAt ?? task?.createdAt ?? person.settlements[id]?.history?.[0]?.observedAt ?? new Date(now).toISOString();
  const dates = schedule.length ? { opened, work: closes ?? "", decision: decides ?? "", objections: phase === "paid" ? opened : stage("challenge"), payout: phase === "paid" ? person.settlements[id]?.history?.[0]?.observedAt ?? opened : ruled } : null;
  return { id, seal: terms?.manifestHash ?? null, dates, title: task?.title ?? part?.title ?? offer?.title ?? seat?.title ?? terms?.title ?? "", role, phase, reward: life?.reward ?? terms?.reward ?? null, funds, says, course, turn: items.length > 0 || held, due: items[0]?.due ?? (held ? heldUntil(terms) : null) };
}

export function rowsOf(person: Person, state: State): Row[] {
  if (state.view === "empty") return [];
  const rows = [
    ...person.tasks.map(item => rowOf(person, state, item.id, "sponsor")),
    ...person.participation.reservations.map(item => rowOf(person, state, item.taskId, "participant")), ...person.participation.proposals.map(item => rowOf(person, state, item.taskId, "participant")),
    ...state.places.filter(id => !person.participation.reservations.some(item => item.taskId === id)).map(id => rowOf(person, state, id, "participant")),
    ...Object.keys(state.offers).filter(id => !person.participation.proposals.some(item => item.taskId === id)).map(id => rowOf(person, state, id, "participant")),
    ...person.appointments.map(item => rowOf(person, state, item.id, "reviewer")),
  ];
  return inOrder(state.view === "many" ? [...rows, ...invented()] : rows);
}

/** What waits for this person first, then what runs, then drafts and what is over. */
export function inOrder(rows: Row[]): Row[] {
  const rank = (row: Row) => row.phase === "paid" ? 4 : row.phase === "draft" ? 3 : row.turn ? 0 : 1, soon = (row: Row) => row.due && Date.parse(row.due) - now < DAY ? 0 : 1;
  return [...rows].sort((a, b) => rank(a) - rank(b) || (rank(a) ? 0 : soon(a) - soon(b) || b.course.lanes.length - a.course.lanes.length) || (a.due ?? "9").localeCompare(b.due ?? "9"));
}
