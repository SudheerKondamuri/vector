import type { CandidateView, DiscoveryTask, ReviewView, SettlementView } from "@/lib/app-data/types";
import { byParticipant, participantName } from "@/lib/app-data/selectors";

/** A task drawn as lines: one line for everybody who takes part, from the terms to the payout. */
export const STAGES = ["Terms", "Work", "Checks", "Decision", "Objections", "Payout"] as const;
export const STAGE_KEYS = ["terms", "work", "checks", "decision", "objections", "payout"] as const;
export type StageKey = typeof STAGE_KEYS[number];

/** What stands on a line at a stage. Every sign has its own shape, so that nothing depends on colour. */
export type Sign = "free" | "arrived" | "passed" | "waiting" | "failed" | "contested" | "aside" | "paid" | "returned";

export interface Lane { id: string; name: string; yours: boolean; ahead: boolean; signs: Partial<Record<number, Sign>> }

export interface Course {
  lanes: Lane[];
  /** Written but not fixed yet, fixed but not open yet, or open. */
  terms: "draft" | "fixed" | "open";
  /** The stage where the viewer has to do something. */
  turn: number | null;
  /** The stage the task is in. */
  now: number;
}

const PERSON = "sponsor-review@1";

function signs(candidate: CandidateView, review: ReviewView): Lane["signs"] {
  const by = new Map(review.criteria.map(item => [item.id, item.method]));
  const people = candidate.outcomes.filter(item => by.get(item.criterion) === PERSON);
  const machine = candidate.outcomes.filter(item => by.get(item.criterion) !== PERSON);
  const read = (list: CandidateView["outcomes"]): Sign | undefined => !list.length ? undefined : list.some(item => item.status === "failed") ? "failed" : list.every(item => item.status === "passed") ? "passed" : "waiting";
  const checked = read(machine) ?? (people.length ? "passed" : "waiting"), judged = read(people);
  const out: Lane["signs"] = { 1: "arrived", 2: checked };
  if (checked !== "passed") return out;
  const chosen = review.current?.winner === candidate.id || (review.nomination?.id === candidate.id && !review.nomination.superseded);
  const closed = review.stage !== "submission";
  if (judged) out[3] = judged === "passed" && !chosen && review.current?.winner ? "aside" : judged === "passed" && !chosen ? "waiting" : judged;
  else if (closed) out[3] = chosen ? "passed" : "aside";
  if (review.disputes.some(item => item.submissionId === candidate.id && !item.outcome && !item.lapsed)) out[4] = "contested";
  else if (chosen && out[3] === "passed") out[4] = review.resolution ? "passed" : "waiting";
  return out;
}

/** The lines of a task as its viewer may know them. Whatever the server does not tell stays a line without a result. */
export function courseOf(input: {
  terms: DiscoveryTask | null; review?: ReviewView; settlement?: SettlementView; phase: string;
  proposals?: { id: string; participant: string }[]; picked?: string; place?: boolean; turn?: number | null;
}): Course {
  const { terms, review, settlement, phase, proposals = [], picked, place } = input;
  const turn = input.turn ?? null;
  if (phase === "draft" || !terms) return { lanes: [], terms: "draft", turn, now: 0 };
  const free = (count: number, from = 0): Lane[] => Array.from({ length: Math.max(0, count) }, (_, index) => ({ id: `free-${index + from}`, name: "Free place", yours: false, ahead: false, signs: { 1: "free" } }));
  if (phase === "awaiting-funding") return { lanes: free(terms.capacity), terms: "fixed", turn, now: 0 };
  if (proposals.length) return {
    lanes: proposals.map(item => ({ id: item.id, name: item.participant, yours: false, ahead: item.id === picked, signs: { 1: picked ? item.id === picked ? "arrived" : "aside" : "waiting" } })),
    terms: "open", turn, now: 1,
  };
  const lanes: Lane[] = byParticipant(review ?? { candidates: [], revisions: {} }).map(item => ({
    id: item.id, name: participantName(review!, item.id), yours: item.id === review!.ownSubmission,
    ahead: review!.resolution?.winner === item.id || review!.current?.winner === item.id || (review!.nomination?.id === item.id && !review!.nomination.superseded), signs: signs(item, review!),
  }));
  if (place) lanes.push({ id: "yours", name: "Your place", yours: true, ahead: false, signs: { 1: "free" } });
  const taken = terms.capacity - terms.availableSlots - lanes.length + (place ? 1 : 0);
  for (let index = 0; index < taken; index++) lanes.push({ id: `other-${index}`, name: "Another participant", yours: false, ahead: false, signs: { 1: "arrived" } });
  if (phase === "open") lanes.push(...free(terms.availableSlots - (place ? 1 : 0)));
  if (settlement && ["paid", "refunded", "unresolved-refunded", "timeout-refunded"].includes(settlement.status)) for (const lane of lanes) if (lane.ahead) {
    lane.signs = { ...lane.signs, 3: "passed", 4: "passed", 5: settlement.status === "paid" ? "paid" : "returned" };
  }
  const now = { open: 1, "sponsor-review": 3, challenge: 4, "primary-review": 4, "backup-review": 4, "recovery-review": 4, resolved: 5, announced: 5, paid: 5, refunded: 5 }[phase] ?? 1;
  return { lanes, terms: "open", turn, now };
}

export type Tone = "guide" | "free" | "other" | "yours" | "ahead" | "failed" | "contested" | "aside";
export interface Drawing {
  x: number[]; middle: number;
  lines: { id: string; d: string; tone: Tone }[];
  marks: { id: string; stage: number; x: number; y: number; sign: Sign; turn: boolean; tone: Tone }[];
  lanes: { id: string; name: string; y: number }[];
}

const round = (value: number) => Math.round(value * 10) / 10;
/** A level line that changes its height between two points. */
const bend = (x1: number, y1: number, x2: number, y2: number) => {
  if (y1 === y2) return `L${round(x2)} ${round(y2)}`;
  const reach = (x2 - x1) * 0.5;
  return `C${round(x1 + reach)} ${round(y1)} ${round(x2 - reach)} ${round(y2)} ${round(x2)} ${round(y2)}`;
};

export function draw(course: Course, { width, height, gap, start = 7, tail = 44, named }: { width: number; height: number; gap: number; start?: number; tail?: number; /** The lines carry names at their beginning, and nothing may run through those. */ named?: boolean }): Drawing {
  const step = (width - start - tail) / 5, middle = round(height / 2), arrive = 0.6;
  const x = STAGES.map((_, index) => round(start + index * step));
  const lines: Drawing["lines"] = [], marks: Drawing["marks"] = [], lanes: Drawing["lanes"] = [];
  const count = course.lanes.length;
  // The line of the winner takes the middle once nobody objects any more.
  const joins = course.lanes.some(lane => lane.signs[4] === "contested") ? 5 : 4;
  let furthest = 0;
  course.lanes.forEach((lane, index) => {
    const y = round(middle + (index - (count - 1) / 2) * gap);
    lanes.push({ id: lane.id, name: lane.name, y });
    const reached = Math.max(...Object.keys(lane.signs).map(Number)), last = lane.signs[reached]!;
    const free = last === "free", tone: Tone = free && !lane.yours ? "free" : lane.yours ? "yours" : lane.ahead ? "ahead" : last === "aside" ? "aside" : "other";
    let d = `M${x[0]} ${middle}${bend(x[0], middle, x[1], y)}`;
    if (reached === 1) {
      const end = x[1] + step * (last === "waiting" || last === "aside" ? 0 : arrive);
      if (end > x[1]) d += `L${round(end)} ${y}`;
      lines.push({ id: lane.id, d, tone });
      marks.push({ id: lane.id, stage: 1, x: round(end), y, sign: last, turn: course.turn === 1 && (last === "waiting" || lane.yours), tone });
      if (!free) furthest = Math.max(furthest, 1);
      return;
    }
    marks.push({ id: lane.id, stage: 1, x: round(x[1] + step * arrive), y, sign: "arrived", turn: false, tone });
    const level = (stage: number) => lane.ahead && stage >= joins ? middle : y;
    const solid = last === "contested" ? 3 : reached;
    d += `L${x[2]} ${y}`;
    for (let stage = 3; stage <= solid; stage++) d += bend(x[stage - 1], level(stage - 1), x[stage], level(stage));
    lines.push({ id: lane.id, d, tone });
    if (last === "contested") lines.push({ id: `${lane.id}-again`, d: `M${x[3]} ${y}L${x[4]} ${y}`, tone: "contested" });
    for (let stage = 2; stage <= reached; stage++) {
      const sign = lane.signs[stage];
      if (sign) marks.push({ id: lane.id, stage, x: x[stage], y: level(stage), sign, turn: course.turn === stage && (sign === "waiting" || sign === "contested" || (sign === "failed" && lane.yours)), tone });
    }
    furthest = Math.max(furthest, reached);
  });
  if (!count) lines.push({ id: "trunk", d: `M${x[0]} ${middle}L${x[1]} ${middle}`, tone: "guide" });
  // What lies ahead: a faint way on from where the lines have come to.
  const paid = marks.some(item => item.stage === 5);
  const reached = marks.length ? Math.max(...marks.map(item => item.x)) + 19 : x[1], from = Math.max(reached, named && count && furthest <= 1 ? x[1] + step * 0.72 : 0);
  if (!paid) lines.push({ id: "guide", d: `M${round(from)} ${middle}L${x[5]} ${middle}`, tone: "guide" });
  return { x, middle, lines, marks, lanes };
}
