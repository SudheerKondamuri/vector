import type { CandidateView, DiscoveryCriterion, DiscoveryTask } from "@/lib/app-data/types";
import type { Receipt } from "../data";

export const PERSON = "sponsor-review@1";
interface Config { minWords?: number; maxWords?: number; requiredHeadings?: string[] }

/** How a requirement is checked, in words for people who never saw Vector. */
export function how(item: DiscoveryCriterion): string {
  return ({
    [PERSON]: "The sponsor decides and says why.",
    "document-structure@1": (item.config as Config | undefined)?.requiredHeadings?.length ? "Vector counts the words and looks for the headings." : "Vector counts the words.",
    "json-schema@1": "Vector compares the data with the agreed form.",
    "csv-schema@1": "Vector compares every row with the agreed form.",
    "output-match@1": "Vector compares it with an answer that stays hidden until the end.",
    "repository-tests@1": "Vector runs the tests, one of them hidden, in a sealed sandbox.",
    "program-output@1": "Vector runs the program with input that stays hidden.",
    "score@1": "Vector runs the program and measures the result.",
  } as Record<string, string>)[item.method] ?? "Vector checks it automatically.";
}

export interface Finding { text: string; range?: { value: number; min?: number; max?: number; unit: string }; places: string[] }
/** What a check found, from its recorded result. */
export function finding(item: DiscoveryCriterion, result: Receipt["results"][number] | undefined, status: string): Finding {
  const config = (item.config ?? {}) as Config, value = result?.metric, passed = status === "passed", places = (config.requiredHeadings ?? []).map(each => each.toLowerCase().replace(/[^a-z0-9]+/g, "-"));
  if (item.method === "document-structure@1" && value !== undefined) return { text: places.length ? passed ? `All ${places.length} headings are there.` : "A heading is missing." : "", range: { value, min: config.minWords, max: config.maxWords, unit: "words" }, places };
  if (item.method === "repository-tests@1") return { text: passed ? "Every test passes, also the hidden one." : "The hidden test fails. The project’s own tests are not enough.", places };
  if (item.method === "program-output@1") { const all = result?.details?.tests ?? 1; return { text: passed ? "Every hidden case comes out right." : `${result?.details?.failed ?? 1} of ${all} hidden ${all === 1 ? "case" : "cases"} comes out wrong.`, places }; }
  if (item.method === "output-match@1") return { text: passed ? "Equal to the hidden answer." : `${value} ${value === 1 ? "difference" : "differences"} from the hidden answer.`, places };
  if (item.method === "csv-schema@1") return { text: `${passed ? "All" : "Not all"} ${value ?? ""} rows have the agreed form.`, places };
  if (item.method === "score@1" && value !== undefined) return { text: `${value.toLocaleString("en-GB")}. Lower is better.`, places };
  return { text: passed ? "Agrees." : status === "failed" ? "Does not agree." : "Not checked yet.", places };
}

export function wins({ selection }: DiscoveryTask) {
  return selection.method === "first-valid" ? "The first delivery that meets every requirement wins." : selection.method === "best-measured" ? `The ${selection.direction === "min" ? "lowest" : "highest"} measured result wins.` : "The sponsor chooses among the deliveries that meet every requirement.";
}

export const state = (candidate: CandidateView, id: string) => candidate.outcomes.find(item => item.criterion === id)?.status ?? "not-evaluated";
export const verdict = (status: string) => status === "passed" ? "Meets it" : status === "failed" ? "Does not meet it" : "Open";
/** Numbers that somebody names in a statement. */
export const numbers = (text: string) => new Set([...text.matchAll(/\d+(?:[.,]\d+)?/g)].map(match => match[0]));
