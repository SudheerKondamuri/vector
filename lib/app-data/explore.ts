/**
 * What somebody looks for among the open work. It stands in the address, so that it can be passed on, and is still there for whoever comes
 * back. The server does the looking.
 */
import { parseAmount } from "../competitive/lifecycle.ts";
import type { Row } from "./board.ts";
import type { DeliverableFormat, DiscoveryQuery, DiscoveryTask } from "./types";
import { count, day, lower } from "./words.ts";

/** Each of these is a word in a sentence: "Show me … that pays …, … first. It is checked …" */
export const WORK = { all: "any work", code: "software", data: "data", text: "writing", files: "designs and files" } as const;
export const FIRST = { reward: "the best paid", deadline: "the most urgent", places: "the least crowded", newest: "the newest" } as const;
export const CHECKED = { all: "in any way", automatic: "by programs only", hybrid: "by programs and people", "sponsor-reviewed": "by people only" } as const;
export const PART = { all: "in any way", open: "at the same time as others", claim: "alone, if I am first", assigned: "alone, if the sponsor chooses me" } as const;
export const WINNER = { all: "in any way", "first-valid": "by being first", "best-measured": "by the best result", "sponsor-choice": "by the sponsor" } as const;
const AMOUNTS = [10, 50, 100, 500];
const FORMATS: Record<Exclude<keyof typeof WORK, "all">, DeliverableFormat[]> = { code: ["change-set", "unified-diff"], data: ["json", "csv"], text: ["markdown", "text"], files: ["file"] };

export interface Asked {
  work: keyof typeof WORK; /** The smallest reward in whole units of the token. "0" is any. */ pays: string; first: keyof typeof FIRST;
  find: string; checked: keyof typeof CHECKED; part: keyof typeof PART; winner: keyof typeof WINNER; /** Only with a free place. */ free: boolean;
}
export const ANY: Asked = { work: "all", pays: "0", first: "reward", find: "", checked: "all", part: "all", winner: "all", free: false };

export function askedIn(query: URLSearchParams): Asked {
  const one = <Key extends string>(name: string, options: Record<Key, string>, other: Key): Key => { const value = query.get(name); return value !== null && Object.hasOwn(options, value) ? value as Key : other; };
  const pays = query.get("pays") ?? "";
  return {
    work: one("work", WORK, ANY.work), pays: /^\d{1,12}(\.\d{1,6})?$/.test(pays) && Number(pays) > 0 ? pays : ANY.pays, first: one("first", FIRST, ANY.first),
    find: (query.get("q") ?? "").slice(0, 200), checked: one("checked", CHECKED, ANY.checked), part: one("part", PART, ANY.part), winner: one("winner", WINNER, ANY.winner), free: query.get("free") === "1",
  };
}
export function addressOf(asked: Asked): string {
  const query = new URLSearchParams();
  for (const key of ["work", "pays", "first", "checked", "part", "winner"] as const) if (asked[key] !== ANY[key]) query.set(key, asked[key]);
  if (asked.find.trim()) query.set("q", asked.find.trim());
  if (asked.free) query.set("free", "1");
  return `/explore${query.size ? `?${query}` : ""}`;
}
/** What the server is asked. An amount needs the decimals of the token. */
export function queryOf(asked: Asked, decimals: number | null, cursor?: string): DiscoveryQuery {
  return {
    q: asked.find.trim() || undefined, format: asked.work === "all" ? undefined : FORMATS[asked.work].join(","),
    minRewardAtomic: asked.pays !== ANY.pays && decimals !== null ? parseAmount(asked.pays, decimals) ?? undefined : undefined,
    mode: asked.checked === "all" ? undefined : asked.checked, participation: asked.part === "all" ? undefined : asked.part, selection: asked.winner === "all" ? undefined : asked.winner,
    open: asked.free || undefined, sort: asked.first, limit: 20, cursor,
  };
}
/** Something is left out of the list. The order leaves nothing out. */
export const isNarrow = (asked: Asked) => addressOf({ ...asked, first: ANY.first }) !== "/explore";
/** Whether something is asked that only stands in the second sentence. */
export const isExact = ({ checked, part, winner, free }: Asked) => checked !== "all" || part !== "all" || winner !== "all" || free;
/** The amounts to choose from, with the one that an address asks for. */
export const paysFor = (pays: string): Record<string, string> => Object.fromEntries([["0", "any amount"], ...[...new Set([...AMOUNTS, Number(pays)])].filter(Boolean).sort((a, b) => a - b).map(value => [String(value), `${value.toLocaleString("en-GB", { maximumFractionDigits: 6 })} or more`])]);

/** What the viewer already is in an open agreement. */
export type Mine = "sponsor" | "reviewer" | "place" | "offer" | null;
export function mineIn({ id, role }: Pick<DiscoveryTask, "id" | "role">, rows: Row[] | null): Mine {
  if (role === "sponsor" || role === "reviewer") return role;
  const row = rows?.find(each => each.id === id);
  return row?.role !== "participant" || row.group !== "running" ? null : row.place ? "place" : "offer";
}
const MINE = { sponsor: "your own agreement", reviewer: "you review it", place: "you take part", offer: "you sent an offer" };
/** One line about the places and the time. */
export function placesText({ capacity, availableSlots: free, policies, submissionDeadline }: Pick<DiscoveryTask, "capacity" | "availableSlots" | "policies" | "submissionDeadline">, mine: Mine, now: number): string {
  const says = mine ? MINE[mine] : policies?.participation.mode === "assigned" ? free ? "the sponsor chooses one person" : "the sponsor chose somebody"
    : capacity === 1 ? free ? "one place, free" : "one place, taken" : free === 0 ? `all ${lower(count(capacity, "place"))} taken` : `${lower(count(free, "of", "of"))} ${lower(count(capacity, "place"))} free`;
  return `${says}, until ${day(submissionDeadline, now)}`;
}
/** The same as short lines. Of many places it draws the share, and never none or all of them if that is not so. */
export function placesDrawn({ capacity, availableSlots: free }: Pick<DiscoveryTask, "capacity" | "availableSlots">, most = 5): { all: number; free: number } {
  if (capacity <= most) return { all: capacity, free };
  return { all: most, free: free === 0 ? 0 : free >= capacity ? most : Math.max(1, Math.min(most - 1, Math.round(free / capacity * most))) };
}
/** The beginning of a long text, in whole words and in its own paragraphs. */
export function briefly(text: string, most = 520): string[] {
  const out: string[] = [];
  let room = most;
  for (const part of text.trim().split(/\n\s*\n/)) {
    if (part.length <= room) { out.push(part); room -= part.length; continue; }
    if (room > 80 || !out.length) out.push(`${part.slice(0, room).replace(/[\s,;:.]*\S*$/, "")} …`);
    else out[out.length - 1] += " …";
    break;
  }
  return out;
}
