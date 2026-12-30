import type { Phase } from "../competitive/lifecycle.ts";
import { byParticipant, participantName } from "./participants.ts";
import type { AgreementLine } from "./types";

/** The method of a requirement that a person judges. */
export const PERSON = "sponsor-review@1";

/**
 * An agreement drawn as cords. A cord is one participant, from the terms to the payout, and each hairline in it is one requirement of the
 * agreement. So a cord shows what holds, what a person still has to judge, and which promise broke.
 */
export const STAGES = ["Terms", "Work", "Checks", "Decision", "Objections", "Payout"] as const;
export const STAGE_KEYS = ["terms", "work", "checks", "decision", "objections", "payout"] as const;
export type StageKey = typeof STAGE_KEYS[number];

/** What stands on a cord at a stage. Every sign has its own shape, so that nothing depends on colour. */
export type Sign = "free" | "arrived" | "passed" | "waiting" | "failed" | "contested" | "aside" | "paid" | "returned";
export type Hold = "none" | "passed" | "waiting" | "failed" | "contested";
/** One requirement on one cord: checked by a program at stage 2, or judged by a person at stage 3. */
export interface Thread { id: string; stage: 2 | 3; hold: Hold }
export interface Lane { id: string; name: string; yours: boolean; ahead: boolean; signs: Partial<Record<number, Sign>>; threads: Thread[]; at: string | null }
export interface Course {
  lanes: Lane[]; needs: { id: string; stage: 2 | 3; text: string }[];
  /** Written but not fixed yet, fixed but not open yet, or open. */
  terms: "draft" | "fixed" | "open";
  /** The stage where the viewer has to do something. */
  turn: number | null;
  /** The stage the agreement is in. */
  now: number;
}

/** What a line needs to know about an agreement and about who takes part. The lists send exactly this, so a line looks the same everywhere. */
export type LineTerms = Pick<AgreementLine, "capacity" | "availableSlots" | "criteria">;
type Judged = NonNullable<AgreementLine["review"]>;
export type LineReview = Omit<Judged, "disputes"> & { disputes: (Omit<Judged["disputes"][number], "lapsed"> & { lapsed?: boolean })[] };
type Candidate = LineReview["candidates"][number];

/** The stage that each phase belongs to. */
const NOW: Record<Phase, number> = {
  draft: 0, "awaiting-funding": 0, "funding-unconfirmed": 0, "funding-lapsed": 0, abandoned: 0, open: 1, "sponsor-review": 3, challenge: 4, "primary-review": 4, "backup-review": 4, "recovery-review": 4,
  "resolution-overdue": 5, resolved: 5, announced: 5, paid: 5, refunded: 5, "unresolved-refunded": 5, "timeout-refunded": 5,
};
export const stageOf = (phase: Phase) => NOW[phase];
/** Fixed, but nobody can take part: not paid in yet, or never. */
export const isClosedBefore = (phase: Phase) => ["awaiting-funding", "funding-unconfirmed", "funding-lapsed", "abandoned"].includes(phase);

function signs(candidate: Candidate, review: LineReview): Lane["signs"] {
  const by = new Map(review.criteria.map(item => [item.id, item.method]));
  const people = candidate.outcomes.filter(item => by.get(item.criterion) === PERSON), machine = candidate.outcomes.filter(item => by.get(item.criterion) !== PERSON);
  const read = (list: Candidate["outcomes"]): Sign | undefined => !list.length ? undefined : list.some(item => item.status === "failed") ? "failed" : list.every(item => item.status === "passed") ? "passed" : "waiting";
  const checked = read(machine) ?? (people.length ? "passed" : "waiting"), judged = read(people);
  const out: Lane["signs"] = { 1: "arrived", 2: checked };
  if (checked !== "passed") return out;
  const chosen = review.current?.winner === candidate.id || (review.nomination?.id === candidate.id && !review.nomination.superseded), closed = review.stage !== "submission";
  if (judged) out[3] = judged === "passed" && !chosen && review.current?.winner ? "aside" : judged === "passed" && !chosen ? "waiting" : judged;
  else if (closed) out[3] = chosen ? "passed" : "aside";
  if (review.disputes.some(item => item.submissionId === candidate.id && !item.outcome && !item.lapsed)) out[4] = "contested";
  else if (chosen && out[3] === "passed") out[4] = review.resolution ? "passed" : "waiting";
  return out;
}

/** More cords than this cannot be told apart in one picture. */
const MOST = 9;
/** The cords of an agreement as its viewer may know them. Whatever the server does not tell stays a cord without a result. */
export function courseOf(input: {
  terms: LineTerms | null; review?: LineReview | null; phase: Phase;
  /** `own`: the viewer wrote it. */
  proposals?: { id: string; participant: string; own?: boolean }[]; /** The viewer holds a place and has not delivered yet. */ place?: boolean; turn?: number | null;
}): Course {
  const { terms, review, phase, proposals = [], place } = input, turn = input.turn ?? null, now = NOW[phase];
  const needs = (terms?.criteria ?? []).map(item => ({ id: item.id, stage: item.method === PERSON ? 3 as const : 2 as const, text: item.description }));
  const blank = (hold: Hold = "none"): Thread[] => needs.map(({ id, stage }) => ({ id, stage, hold }));
  if (phase === "draft" || !terms) return { lanes: [], needs, terms: "draft", turn, now: 0 };
  const lane = (part: Partial<Lane> & Pick<Lane, "id" | "name" | "signs">): Lane => ({ yours: false, ahead: false, threads: blank(), at: null, ...part });
  const free = (count: number): Lane[] => Array.from({ length: Math.max(0, count) }, (_, index) => lane({ id: `free-${index}`, name: "Free place", signs: { 1: "free" } }));
  // More than nine free places say nothing more than nine.
  if (isClosedBefore(phase)) return { lanes: free(Math.min(terms.capacity, MOST)), needs, terms: "fixed", turn, now };
  if (proposals.length && phase === "open" && !review?.candidates.length) return {
    lanes: proposals.slice(0, MOST).map(item => lane({ id: item.id, name: item.own ? "Your offer" : item.participant, yours: Boolean(item.own), signs: { 1: "waiting" } })), needs, terms: "open", turn, now,
  };
  const over = now === 5 && ["paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(phase);
  const lanes = byParticipant(review ?? { candidates: [], revisions: {} }).map(item => {
    const ahead = review!.resolution?.winner === item.id || review!.current?.winner === item.id || (review!.nomination?.id === item.id && !review!.nomination.superseded), at = signs(item, review!);
    const threads = blank().map((thread): Thread => {
      const status = item.outcomes.find(each => each.criterion === thread.id)?.status;
      if (review!.disputes.some(each => each.submissionId === item.id && each.criterion === thread.id && !each.outcome && !each.lapsed)) return { ...thread, hold: "contested" };
      return { ...thread, hold: status === "passed" ? "passed" : status === "failed" ? "failed" : (at[thread.stage] ? "waiting" : "none") };
    });
    return lane({ id: item.id, name: participantName(review!, item.id), yours: item.id === review!.ownSubmission, ahead, threads, at: item.at ?? null,
      signs: over && phase === "paid" && ahead ? { ...at, 3: "passed", 4: "passed", 5: "paid" } : at });
  });
  if (place) lanes.push(lane({ id: "yours", name: "Your place", yours: true, signs: { 1: "free" } }));
  // Places that somebody else took. Who it is, and how far they are, is not told to participants.
  const taken = phase === "open" ? Math.max(0, terms.capacity - terms.availableSlots - lanes.length) : 0;
  for (let index = 0; index < Math.min(taken, MOST - lanes.length); index++) lanes.push(lane({ id: `other-${index}`, name: "Somebody else", signs: { 1: "arrived" } }));
  if (phase === "open") lanes.push(...free(Math.min(terms.availableSlots, Math.max(1, MOST - lanes.length))));
  return { lanes, needs, terms: "open", turn, now };
}

export type Tone = "free" | "other" | "yours" | "ahead" | "aside";
export const toneOf = (lane: Lane): Tone => {
  const last = lane.signs[Math.max(...Object.keys(lane.signs).map(Number))];
  return lane.yours ? "yours" : last === "free" ? "free" : lane.ahead ? "ahead" : last === "aside" ? "aside" : "other";
};

/** A place where a cord changes its height or opens: `s` is the distance between its hairlines there. */
interface Knot { x: number; y: number; s: number }
export interface DrawnThread { id: string; d: string; /** The part after the delivery, where the promise turned out not to hold. */ broken: string | null; hold: Hold; x: number; y: number }
export interface DrawnLane {
  id: string; name: string; tone: Tone; y: number; sheath: string; width: number; threads: DrawnThread[]; again: string | null;
  signs: { stage: number; x: number; y: number; sign: Sign; turn: boolean }[]; end: { x: number; y: number };
}
export interface Drawing { x: number[]; middle: number; lanes: DrawnLane[]; ahead: string | null; height: number }

const round = (value: number) => Math.round(value * 10) / 10;
/** Every path has the same number of parts, so that one drawing can turn into another. */
const trace = (knots: Knot[], offset: number, end = Infinity, begin = 0) => {
  let last = { x: knots[begin].x, y: knots[begin].y + offset * knots[begin].s }, d = `M${round(last.x)} ${round(last.y)}`;
  for (const knot of knots.slice(begin + 1)) {
    const next = knot.x > end + .01 ? last : { x: knot.x, y: knot.y + offset * knot.s }, reach = (next.x - last.x) * .5;
    d += `C${round(last.x + reach)} ${round(last.y)} ${round(next.x - reach)} ${round(next.y)} ${round(next.x)} ${round(next.y)}`; last = next;
  }
  return d;
};

export interface Plan {
  /** Where the six stages stand. */
  x: number[]; middle: number;
  /** The distances between cords, between hairlines, and between hairlines where each one is checked. */
  gap: number; tight: number; open: number;
  /** Where a cord leaves the seal, and how far behind the start of the work a delivery stands. */
  from: number; arrive: number;
  /** For dates: where a delivery really arrived, and where the present is. Nothing that happened lies behind it. */
  at?: (lane: Lane) => number | null; present?: number;
}

export function draw(course: Course, plan: Plan): Drawing {
  const { x, middle, gap, tight, open, from, arrive, present = Infinity } = plan, count = course.lanes.length, wires = Math.max(1, course.needs.length);
  // The cord of the winner takes the middle once nobody objects any more.
  const joins = course.lanes.some(lane => lane.signs[4] === "contested") ? 5 : 4;
  const lanes = course.lanes.map((lane, index): DrawnLane => {
    const y = round(middle + (index - (count - 1) / 2) * gap), tone = toneOf(lane), reached = Math.max(...Object.keys(lane.signs).map(Number)), last = lane.signs[reached]!;
    const delivered = Math.min(plan.at?.(lane) ?? x[1] + arrive, present), level = (stage: number) => lane.ahead && stage >= joins ? middle : y;
    const column = (stage: number) => Math.max(Math.min(x[stage], stage <= reached ? present : Infinity), delivered + (stage - 1) * 10);
    const step = column(3) - column(2), shut = Math.min(step * .4, 60);
    const knots: Knot[] = [
      { x: from, y: middle, s: tight }, { x: x[1], y, s: tight }, { x: delivered, y, s: tight }, { x: column(2), y, s: open }, { x: column(3), y: level(3), s: open },
      { x: column(3) + shut, y: level(3), s: tight }, { x: column(4), y: level(4), s: tight }, { x: column(5), y: level(5), s: tight },
    ];
    const stop = reached === 1 ? last === "waiting" || last === "aside" ? knots[1].x : knots[2].x : last === "contested" ? knots[4].x : reached === 3 ? knots[4].x : reached === 2 ? knots[3].x : reached === 4 ? knots[6].x : knots[7].x;
    const threads = lane.threads.length ? lane.threads : [{ id: "all", stage: 3 as const, hold: "none" as const }];
    const place = (stage: number) => stage === 1 ? { x: round(stop < knots[2].x ? knots[1].x : knots[2].x), y } : { x: round(stage === 2 ? knots[3].x : stage === 3 ? knots[4].x : stage === 4 ? knots[6].x : knots[7].x), y: round(level(stage)) };
    return {
      id: lane.id, name: lane.name, tone, y, width: (wires - 1) * tight + 7, sheath: trace(knots, 0, stop), end: { x: round(stop), y: round(last === "contested" ? y : level(reached)) },
      threads: threads.map((thread, at) => {
        const offset = at - (threads.length - 1) / 2, knot = knots[thread.stage === 2 ? 3 : 4];
        const broke = thread.hold === "failed" || thread.hold === "contested", end = broke ? Math.min(stop, knot.x) : stop;
        return { id: thread.id, hold: thread.hold, d: trace(knots, offset, end), broken: broke ? trace(knots, offset, end, 2) : null, x: round(knot.x), y: round(knot.y + offset * knot.s) };
      }),
      again: last === "contested" ? `M${round(knots[4].x)} ${y}L${round(knots[6].x)} ${y}` : null,
      signs: Object.entries(lane.signs).map(([key, sign]) => { const stage = Number(key); return { stage, sign: sign!, ...place(stage), turn: course.turn === stage && (sign === "waiting" || sign === "contested" || (stage === 1 && lane.yours) || (sign === "failed" && lane.yours)) }; }),
    };
  });
  return { x, middle, lanes, ahead: course.lanes.find(lane => lane.ahead)?.id ?? null, height: Math.max(1, count) * gap };
}
