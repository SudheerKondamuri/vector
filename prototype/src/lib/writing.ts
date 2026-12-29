import type { Terms } from "../data";
import { PERSON } from "./judge";
import { count, lower } from "./say";

/** An agreement while its sponsor writes it. It has the same decisions as the application's form, in the words of the text itself. */
export type Check = "me" | "words" | "form" | "match" | "tests" | "score";
export interface Need { id: number; text: string; by: Check; a: string; b: string }
export interface Writing {
  title: string; why: string; limits: string; files: { name: string; size: number; seen: "all" | "them" | "none" }[]; deliver: string;
  way: "open" | "one" | "offers"; places: number; hold: number; until: string; again: number;
  needs: Need[]; wins: "choice" | "first" | "best"; lower: "lower" | "higher"; decide: number; object: number; reviewers: [string, string]; pays: string;
  /** The fingerprint of the text, once it is fixed. */ fixed: string; accepted: boolean; paid: boolean;
}
export const BLANK: Writing = { title: "", why: "", limits: "", files: [], deliver: "", way: "open", places: 3, hold: 3, until: "", again: 2, needs: [], wins: "choice", lower: "lower", decide: 7, object: 3, reviewers: ["", ""], pays: "", fixed: "", accepted: false, paid: false };

export const CHECKS: Record<Check, string> = { me: "I judge it", words: "Vector counts the words", form: "Vector checks the form of the data", match: "Vector compares it with the right answer", tests: "Vector runs my tests", score: "Vector measures it" };
const need = (id: number, text: string, by: Check = "me", a = "", b = ""): Need => ({ id, text, by, a, b });

/** How work of a kind usually begins. Every word of it can be changed. */
export const BEGINNINGS: Record<string, Partial<Writing>> = {
  "a program or a fix": { deliver: "The changed files of my project", needs: [need(1, "All my tests pass.", "tests", "npm test"), need(2, "The change is easy to read.")], wins: "choice" },
  data: { deliver: "summary.json", needs: [need(1, "It has the form that our program reads.", "form"), need(2, "Every number is right.", "match")], wins: "first" },
  "the best result": { deliver: "A program, or its changed files", needs: [need(1, "It is better than what we have.", "score")], wins: "best", again: 5 },
  "a text": { deliver: "text.md", needs: [need(1, "It is neither too long nor too short.", "words", "300", "600"), need(2, "Somebody without our knowledge understands it.")], wins: "choice" },
  "a design": { deliver: "design.svg and design.png", needs: [need(1, "It works in the smallest size that we use."), need(2, "It fits what we have.")], wins: "choice" },
};

export interface Gap { id: string; text: string }
/** What a stranger could not know yet. */
export function gaps(from: Writing): Gap[] {
  const out: (Gap | false)[] = [
    !from.title.trim() && { id: "w-title", text: "A title" }, !from.why.trim() && { id: "w-why", text: "Why you need it" }, !from.deliver.trim() && { id: "w-deliver", text: "What to deliver" }, !from.until && { id: "w-until", text: "The last day" },
    !from.needs.some(item => item.text.trim()) && { id: "w-need-new", text: "How you recognise good work" },
    ...from.needs.filter(item => item.text.trim()).map(item => { const what = item.by === "match" && !item.a ? "The right answer" : item.by === "tests" && !item.a.trim() ? "The command for your tests" : item.by === "form" && !item.a.trim() ? "The fields of the data" : item.by === "score" && !item.a ? "The program that measures" : item.by === "words" && !(Number(item.a) || Number(item.b)) ? "How many words" : ""; return what ? { id: `w-need-${item.id}-a`, text: what } : false; }),
    from.wins === "best" && !from.needs.some(item => item.by === "score") && { id: "w-wins", text: "A requirement that Vector measures" },
    !from.reviewers.every(Boolean) && { id: from.reviewers[0] ? "w-reviewer-2" : "w-reviewer-1", text: from.reviewers.some(Boolean) ? "The second reviewer" : "Two reviewers" }, !(Number(from.pays) > 0) && { id: "w-pays", text: "What it pays" },
  ];
  return out.filter(item => item !== false);
}

/** The parts of an agreement that the drawing needs. */
export const asTerms = (from: Writing) => ({ capacity: from.way === "open" ? from.places : 1, availableSlots: from.way === "open" ? from.places : 1, criteria: from.needs.filter(item => item.text.trim()).map(item => ({ id: String(item.id), method: item.by === "me" ? PERSON : item.by, description: item.text })) }) as unknown as Terms;
export const rewardOf = (from: Writing) => Number(from.pays) > 0 ? { atomic: String(Math.round(Number(from.pays) * 1e6)), decimals: 6, symbol: "TEST", display: `${Number(from.pays).toFixed(2)} TEST` } as Terms["reward"] : null;

/** The text in one fixed order, so that the same agreement always has the same fingerprint. */
export const plain = ({ fixed, accepted, paid, ...text }: Writing) => { void fixed; void accepted; void paid; return JSON.stringify(text, Object.keys(text).sort().concat("name", "size", "seen", "id", "text", "by", "a", "b")); };
export const lowerFirst = (text: string) => /^[A-Z][a-z]/.test(text) ? lower(text) : text;
