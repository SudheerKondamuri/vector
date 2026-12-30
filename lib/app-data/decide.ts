/**
 * Who wins and what people decided on the way there, in words. A page of the agreement, its map and its rows all say the same, because
 * they read the same review. Participants stay unnamed: one of them is "you", and the others are numbered for whoever may see them.
 */
import { PERSON } from "./course.ts";
import { BASES, correctionText, endOf, verdict, wins } from "./judge.ts";
import { participantName } from "./participants.ts";
import type { ReadableKind } from "./reader";
import type { CandidateView, DisputeRecord, ReviewView, VerificationCorrection } from "./types";
import { count, day, lower, noun } from "./words.ts";

type Shown = Pick<ReviewView, "candidates" | "ownSubmission" | "revisions">;
const known = ({ candidates, revisions }: Shown, id: string) => candidates.some(item => item.id === id || revisions[item.id]?.some(each => each.id === id));
/** "Participant 2", "You", or "Another participant" for somebody whose work the viewer does not see. */
export const whoIs = (review: Shown, id: string) => !known(review, id) ? "Another participant" : review.ownSubmission && known({ ...review, candidates: review.candidates.filter(item => item.id === review.ownSubmission) }, id) ? "You" : participantName(review, id);
/** The same in the middle of a sentence. */
export const whom = (review: Shown, id: string) => { const name = whoIs(review, id); return /^Participant/.test(name) ? name : lower(name); };

const need = (review: Pick<ReviewView, "criteria">, id: string | null) => review.criteria.find(item => item.id === id)?.description || id || "";

/** What somebody objects to. */
export interface Contested { /** Whose result it is about. */ who: string; submissionId: string | null; criterion: string | null; text: string; /** The result as it was recorded. */ result: "failed" | "passed" | "chosen"; /** A check decided it, and nobody can set its result. */ automatic: boolean }
export function contestedOf(review: Shown & Pick<ReviewView, "criteria" | "nomination" | "provisional" | "leading">, dispute: DisputeRecord): Contested {
  const automatic = (id: string | null) => { const method = review.criteria.find(item => item.id === id)?.method; return Boolean(method) && method !== PERSON; };
  if (dispute.kind === "selection") { const chosen = review.nomination?.id ?? review.provisional?.winner ?? review.leading?.submissionId ?? null; return { who: chosen ? whoIs(review, chosen) : "Another participant", submissionId: chosen, criterion: null, text: "The choice of the winner", result: "chosen", automatic: false }; }
  const about = dispute.kind === "eligibility" ? { id: dispute.targetSubmissionId!, criterion: dispute.targetCriterion, result: "passed" as const } : { id: dispute.submissionId, criterion: dispute.criterion, result: "failed" as const };
  return { who: whoIs(review, about.id), submissionId: about.id, criterion: about.criterion, text: need(review, about.criterion), result: about.result, automatic: automatic(about.criterion) };
}

export interface Written { criterion: string; by: "sponsor" | "reviewer"; outcome: string; text: string }
/** What people wrote about one delivery, next to the requirement that it is about. */
export const writtenOf = ({ audit }: Pick<ReviewView, "audit">, id: string): Written[] => (audit?.decisions ?? []).flatMap((item): Written[] => {
  const [submission, criterion] = item.subject.split("/"), by = ({ "sponsor-assessment": "sponsor", "reviewer-assessment": "reviewer" } as const)[item.kind];
  return by && submission === id && criterion ? [{ criterion, by, outcome: item.outcome ?? "", text: item.reason ?? "" }] : [];
});

export interface Step { at: string; title: string; text: string; reason: string | null }
/** Every recorded decision in its order. */
export function historyOf(review: Parameters<typeof contestedOf>[0] & Pick<ReviewView, "audit" | "role" | "disputes" | "resolution" | "reviewed">): Step[] {
  const sponsor = review.role === "sponsor" ? "You" : "The sponsor", of = (id: string) => whom(review, id);
  return (review.audit?.decisions ?? []).map(({ kind, subject, outcome, reason, at, actorId }) => {
    const id = subject.slice(0, 36), dispute = review.disputes.find(item => item.id === subject), about = dispute ? contestedOf(review, dispute) : null, contested = !about ? "" : about.criterion ? `${about.who}: “${about.text}”` : `${about.text}, ${whom(review, about.submissionId ?? "")}`;
    const say = (title: string, text = "") => ({ at, title, text, reason: reason || null });
    switch (kind) {
      case "nomination": return say(`${sponsor} chose ${of(id)}`);
      case "sponsor-assessment": case "reviewer-assessment": return say(`${kind === "sponsor-assessment" ? sponsor : "A reviewer"} judged ${of(id)}`, `“${need(review, subject.slice(37))}”: ${lower(verdict(outcome ?? ""))}`);
      case "challenge": return say(`${dispute ? whoIs(review, dispute.submissionId) : "Somebody"} objected`, contested);
      case "counterargument": return say(`${sponsor} answered the objection`, contested);
      // Without reviewers nobody rules. The terms then have the check run once more.
      case "ruling": return review.reviewed ? say(`A reviewer ${outcome === "upheld" ? "agreed with" : "rejected"} the objection`, contested) : say("The check runs once more", contested);
      case "verification-correction": { const [disposition, basis] = (outcome ?? "").split("/") as [VerificationCorrection["disposition"], VerificationCorrection["basis"]]; return say(review.reviewed ? "A reviewer set a result aside" : "The first result was set aside", `${whoIs(review, id)}${basis === "contested-result" || basis in BASES ? `: ${lower(correctionText({ disposition, basis }))}` : ""}`); }
      case "verification-retry": return say("The checks were started again", whoIs(review, id));
      case "resolution": return say(actorId ? "A reviewer made the outcome final" : "The outcome became final", outcome === "pay" && review.resolution?.winner ? `The reward goes to ${of(review.resolution.winner)}.` : outcome === "pay" ? "The reward goes to the winner." : "The reward goes back to the sponsor.");
      default: return say(kind.replace(/-/g, " ").replace(/^./, first => first.toUpperCase()), outcome ?? "");
    }
  });
}

/** Whose delivery counts as the winner now: finally, by the choice of the sponsor, or by the results so far. */
export const leaderOf = ({ resolution, nomination, current }: Pick<ReviewView, "resolution" | "nomination" | "current">) => resolution ? resolution.winner : nomination && !nomination.superseded ? nomination.id : current?.winner ?? null;
export const isOpenResult = (candidate: Pick<CandidateView, "outcomes">) => candidate.outcomes.some(item => item.status === "pending-human-review");

export interface Headline { title: string; text: string; /** What somebody wrote as the reason. */ said?: string }
type Deciding = Shown & Pick<ReviewView, "role" | "selection" | "stage" | "schedule" | "resolution" | "nomination" | "current" | "choosing" | "actions" | "criteria" | "policies">;
/** What the page about the decision says first. */
export function headlineOf(review: Deciding, { deliverables, policies }: { deliverables: { name: string; format: string }[]; policies: Parameters<typeof wins>[0]["policies"] }, reason?: string | null): Headline {
  const { role, selection, stage, resolution, nomination, choosing, actions, candidates } = review, [one, many] = noun(deliverables), rules = selection.rules?.trim() || wins({ selection, policies }), leader = leaderOf(review), choice = selection.method === "sponsor-choice", early = stage === "submission" || stage === "sponsor-review";
  const back = "No delivery meets every requirement, so the reward goes back to the sponsor.", standing = nomination && !nomination.superseded ? nomination : null, first = selection.method === "first-valid", due = endOf(review, "sponsor-review"), closed = endOf(review, "challenge");
  if (resolution && !leader) return { title: resolution.status === "pending" ? "There is no result." : "Nobody wins.", text: resolution.status === "pending" ? "The checks of a delivery that could have won never came to a result, so the reward goes back to the sponsor." : back };
  if (resolution) return { title: leader === review.ownSubmission ? "You won." : `${whoIs(review, leader!)} won.`, text: reason ? "" : standing ? "" : wins({ selection, policies }), said: reason ?? standing?.reason };
  if (role === "participant") {
    const still = stage === "challenge" ? ` ${leader === review.ownSubmission ? "Everybody" : "You"} can object until ${day(closed!)}.` : "";
    if (leader) return leader === review.ownSubmission ? { title: `Your ${one} is ahead.`, text: `You win, unless an objection changes that.${still}` } : { title: `Another ${one} is ahead.`, text: `${rules}${still}` };
    if (!early && review.current?.status === "no-eligible") return { title: "Nobody meets every requirement.", text: "So far the reward goes back to the sponsor." };
    return choice ? { title: choosing ? "A reviewer chooses now." : early ? `The sponsor chooses by ${day(due!)}.` : "The decision is still open.", text: rules } : { title: early ? `The sponsor decides by ${day(due!)}.` : "The decision is still open.", text: rules };
  }
  const mine = role === "sponsor", asked = candidates.some(isOpenResult);
  if (standing) return { title: `${mine ? "You" : "The sponsor"} chose ${whom(review, standing.id)}.`, text: "", said: standing.reason };
  if (nomination) return { title: actions.finalize ? "Now you choose the winner." : "The choice no longer stands.", text: `${/^selection/.test(nomination.supersededBy ?? "") ? "A reviewer agreed with an objection to it." : /unrecoverable/.test(nomination.supersededBy ?? "") ? `The checks of that ${one} can have no correct result.` : `That ${one} no longer meets every requirement.`} ${actions.finalize ? "" : "A reviewer chooses now. "}${rules}`.trim() };
  if (choice && choosing && !early) return { title: actions.finalize ? "You choose the winner." : "A reviewer chooses the winner now.", text: `${mine ? "You did not choose in time." : "The sponsor did not choose in time."} ${rules}` };
  if (choice && early) return mine ? { title: candidates.length === 1 ? `Does this ${one} win?` : `Which ${one} wins?`, text: rules } : { title: candidates.length === 1 ? `The sponsor looks at one ${one}.` : `The sponsor compares ${lower(count(candidates.length, one, many))}.`, text: rules };
  if (asked && early) return mine ? { title: candidates.length === 1 ? `Does this ${one} meet every requirement?` : `Which ${many} meet every requirement?`, text: rules } : { title: `The sponsor decides by ${day(due!)}.`, text: rules };
  if (asked) return { title: actions.assessIndependently ? "Now you decide." : "A reviewer decides now.", text: `${mine ? "You" : "The sponsor"} left this open. ${rules}` };
  if (leader) return { title: first ? `${whoIs(review, leader)} was the first to meet every requirement.` : `${whoIs(review, leader)} is ahead.`, text: early ? rules : "That wins, unless an objection changes it." };
  return candidates.some(item => item.eligibility === "pending") ? { title: "The checks are still running.", text: rules } : { title: "Nobody meets every requirement.", text: stage === "submission" ? `Others can still deliver until ${day(endOf(review, "submission")!)}.` : "So far the reward goes back to the sponsor." };
}

const NUMBER = /\d+(?:[.,]\d+)?/g;
export interface Trace { number: string; /** How often it stands in each text. */ in: number[]; /** How it follows from one line of a table, if it does. */ from: string | null }
/**
 * The text with every value on its own. In a table with commas, and between the values of JSON, "40,66" are two numbers, while in a sentence
 * it is one. What stands in quotation marks stays as it is.
 */
function apart(text: string, kind: Compared["kind"]): string {
  if (kind === "json") return text.replace(/"[^"\\]*(?:\\.[^"\\]*)*"|,/g, part => part === "," ? " " : part);
  if (kind !== "table") return text;
  const first = text.slice(0, text.search(/\r?\n|$/)), separator = [",", ";", "\t"].reduce((most, mark) => first.split(mark).length > first.split(most).length ? mark : most);
  return text.replace(new RegExp(`(^|${separator})("[^"]*(?:""[^"]*)*")?`, "gm"), (_, before: string, quoted = "") => `${before && " "}${quoted}`);
}
export interface Compared { name: string; text: string; kind: ReadableKind | null; rows: string[][]; /** It belongs to what the work started from. */ given: boolean }
/** Where the numbers of both sides stand. A file that cannot be read gets no column: an empty one would say that the numbers are not in it. */
export function whereabouts(sides: [string, string], files: (Compared | null)[], terms: string): { names: string[]; traces: Trace[] } {
  const read = files.filter(file => file !== null);
  return { names: read.map(file => file.name), traces: tracesOf([...sides, ...read.map(file => apart(file.text, file.kind)), terms], read.filter(file => file.given).map(file => file.rows)) };
}

/**
 * The numbers that two statements name, and in which texts each of them stands. The first two texts are the statements. `tables` are rows
 * of the files that the work started from: a number that stands nowhere can still follow from one row by plain arithmetic.
 */
export function tracesOf(texts: string[], tables: string[][][] = [], most = 40): Trace[] {
  const found = texts.map(text => { const times = new Map<string, number>(); for (const [number] of text.matchAll(NUMBER)) times.set(number, (times.get(number) ?? 0) + 1); return times; }), named = [...new Set([...(found[0]?.keys() ?? []), ...(found[1]?.keys() ?? [])])].slice(0, most);
  const objection = [...(found[1]?.keys() ?? [])].map(Number), rows = tables.flatMap(table => table.slice(0, 500));
  const follows = (goal: number) => {
    for (const row of rows) {
      const values = row.slice(1).filter(cell => cell.trim()).map(Number).filter(Number.isFinite).slice(0, 12);
      for (const a of values) for (const b of values) if (a > b && a !== goal && b !== goal) {
        if (a - b === goal) return `${a} − ${b}, ${row[0]}`;
        const more = objection.find(c => c > 0 && ![a, b, goal].includes(c) && a - b + c === goal);
        if (more) return `${a} − ${b} + ${more}, ${row[0]}`;
      }
    }
    return null;
  };
  return named.map(number => { const times = found.map(each => each.get(number) ?? 0); return { number, in: times, from: times.slice(2).some(Boolean) || !Number.isFinite(Number(number)) ? null : follows(Number(number)) }; })
    .sort((a, b) => Number(b.in[0] > 0 && b.in[1] > 0) - Number(a.in[0] > 0 && a.in[1] > 0) || b.in[0] - a.in[0]);
}
