/** What a page about one agreement says about each stage and about the whole, in a few words. */
import type { Phase } from "../competitive/lifecycle.ts";
import { isClosedBefore, PERSON, type Course } from "./course.ts";
import { fundsOf } from "./funds.ts";
import { endOf, moments, oneAtATime } from "./judge.ts";
import type { DiscoveryTask, ReviewView, TaskDetail } from "./types";
import { count, day, lower, shortDate } from "./words.ts";

const RETURNED: Phase[] = ["refunded", "unresolved-refunded", "timeout-refunded"];
type Judged = Pick<ReviewView, "candidates" | "disputes" | "nomination" | "choosing" | "stage" | "schedule">;

/** Under each stage: until when it is open, or how it ended. */
export function notesOf({ task, phase, course, review, until, nextDeadline, unknown }: {
  task: Pick<DiscoveryTask, "policies" | "schedule" | "selection" | "mode" | "criteria">; phase: Phase; course: Course; review: Judged | null; /** The viewer holds a place until then. */ until?: string | null; nextDeadline?: string | null;
  /** The deliveries could not be loaded, so nothing is said that depends on them. */ unknown?: boolean;
}): (string | null)[] {
  const over = phase === "paid" || RETURNED.includes(phase), before = isClosedBefore(phase), delivered = review?.candidates.length ?? 0, lanes = course.lanes.filter(lane => review?.candidates.some(item => item.id === lane.id));
  const word = (name: string, iso: string | null | undefined) => iso ? `${name} ${shortDate(iso)}` : null, contested = review?.disputes.filter(item => !item.outcome && !item.lapsed) ?? [];
  const passed = lanes.filter(lane => lane.signs[2] === "passed").length, busy = lanes.filter(lane => lane.signs[2] === "waiting").length, automatic = task.criteria.some(item => item.method !== PERSON), people = task.selection.method === "sponsor-choice" || task.criteria.some(item => item.method === PERSON);
  const halted = review?.candidates.filter(item => item.outcomes.some(each => each.status === "execution-error" || each.status === "unresolved")).length ?? 0;
  const pays = moments(task).find(item => item.label === "The winner is paid")?.at ?? endOf(task, "challenge");
  const said = [
    phase === "abandoned" ? "withdrawn" : phase === "funding-lapsed" ? "never opened" : before ? "not open yet" : "cannot change",
    course.now > 1 ? delivered ? `${delivered} delivered` : review || over ? "nothing came" : "over" : before && phase !== "awaiting-funding" && phase !== "funding-unconfirmed" ? null : word("until", until ?? endOf(task, "submission")),
    !automatic ? "nothing automatic" : busy > halted ? "checking now" : halted ? "not finished" : delivered ? `${passed} of ${delivered} pass` : "automatic",
    !people ? "by the checks" : course.now > 3 || over ? !delivered ? "nothing to decide" : review?.choosing && !over ? "not made yet" : "made" : review?.nomination && !review.nomination.superseded ? "made" : word("by", endOf(task, "sponsor-review")),
    over ? review?.disputes.length ? "ruled" : "over" : contested.length ? word("ruling by", review!.schedule.find(item => item.stage === (review!.stage === "challenge" || review!.stage === "sponsor-review" || review!.stage === "submission" ? "primary" : review!.stage))?.endsAt) : review?.disputes.length ? "ruled" : course.now > 4 ? "none" : word("until", endOf(task, "challenge")),
    phase === "paid" ? "paid" : RETURNED.includes(phase) ? "returned" : phase === "announced" && nextDeadline ? word("from", nextDeadline) : phase === "resolution-overdue" ? "can go back" : phase === "resolved" ? "ready" : contested.length ? "after the ruling" : before && phase !== "awaiting-funding" && phase !== "funding-unconfirmed" ? null : word("from", pays),
  ];
  return unknown ? said.map((text, stage) => stage === 0 || (stage === 5 && (over || ["announced", "resolved", "resolution-overdue"].includes(phase))) ? text : null) : said;
}

/** Where an agreement stands, for somebody who has no part in it. */
export function openText({ task, lifecycle }: Pick<TaskDetail, "task" | "lifecycle">, now = Date.now()): string {
  const { phase } = lifecycle, mode = task.policies?.participation.mode;
  if (phase !== "open") return isClosedBefore(phase) ? fundsOf(lifecycle).text : lifecycle.terminal ? fundsOf(lifecycle).text : "Nobody can take part any more. The deliveries are being judged.";
  const end = day(task.submissionDeadline, now);
  if (mode === "assigned") return `The sponsor chooses who does it. Open until ${end}.`;
  if (oneAtATime(task)) return task.availableSlots ? `Free now. One person works on it at a time, until ${end}.` : `Somebody works on it now. It is open until ${end}.`;
  return task.availableSlots ? `Open until ${end}, and ${lower(count(task.availableSlots, "place is", "places are"))} free.` : `Every place is taken. Deliveries are possible until ${end}.`;
}
