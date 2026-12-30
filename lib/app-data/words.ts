/** How the application writes numbers, dates and names. Every page takes them from here, so that they read the same everywhere. */
import type { RewardDisplay } from "./types";

const DAY = 86_400_000;
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
/** "Three designs", or "14 designs" from ten on. */
export const count = (value: number, one: string, more = `${one}s`) => `${WORDS[value] ?? value.toLocaleString("en-GB")} ${value === 1 ? one : more}`;
export const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);
export const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** "a, b and c" */
export const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const format = (options: Intl.DateTimeFormatOptions) => { const each = new Intl.DateTimeFormat("en-GB", options); return (iso: string) => each.format(new Date(iso)); };
export const date = format({ day: "numeric", month: "long" }), shortDate = format({ day: "numeric", month: "short" }), time = format({ hour: "2-digit", minute: "2-digit" });
const weekday = format({ weekday: "long", day: "numeric", month: "long" }), withYear = format({ day: "numeric", month: "long", year: "numeric" });
const midnight = (value: number) => new Date(value).setHours(0, 0, 0, 0);
/** A date as people say it: "today at 20:24", "tomorrow at 20:24", "Friday 1 January". */
export function day(iso: string, now = Date.now()) {
  const away = Math.round((midnight(Date.parse(iso)) - midnight(now)) / DAY);
  if (away === 0) return `today at ${time(iso)}`;
  if (away === 1) return `tomorrow at ${time(iso)}`;
  if (away === -1) return `yesterday at ${time(iso)}`;
  return away > 0 && away < 8 ? weekday(iso) : Math.abs(away) > 300 ? withYear(iso) : date(iso);
}
/** The same, always with the time of the day. */
export const moment = (iso: string, now = Date.now()) => { const said = day(iso, now); return said.includes(" at ") ? said : `${said}, ${time(iso)}`; };
export const full = (iso: string) => `${weekday(iso)}, ${time(iso)}`;

/** A length of time: "30 minutes", "24 hours", "3 days". */
export function span(seconds: number) {
  const [value, unit] = seconds >= 172_800 ? [seconds / 86_400, "day"] : seconds >= 7200 ? [seconds / 3600, "hour"] : [Math.max(1, seconds / 60), "minute"];
  const round = Math.round(value * 10) / 10;
  return `${round} ${unit}${round === 1 ? "" : "s"}`;
}
/** How long until then, in one unit: "in 12 minutes". Null once it is over. */
export const left = (iso: string, now = Date.now()) => Date.parse(iso) > now ? span(Math.ceil((Date.parse(iso) - now) / 1000)) : null;

/** 60 and not 60.00: the cents only stand there when there are any. */
export const amount = (reward: Pick<RewardDisplay, "display" | "symbol">) => reward.display.replace(` ${reward.symbol}`, "").replace(/\.00$/, "");

export function size(bytes: number) {
  const [value, unit] = bytes >= 1_048_576 ? [bytes / 1_048_576, "MB"] : bytes >= 1024 ? [bytes / 1024, "KB"] : [bytes, bytes === 1 ? "byte" : "bytes"];
  return `${value >= 100 || unit.startsWith("byte") ? Math.round(value).toLocaleString("en-GB") : Math.round(value * 10) / 10} ${unit}`;
}

const NOUNS = new Set(["design", "page", "report", "guide", "summary", "plan", "text", "script", "video", "logo", "translation"]);
/** What only accompanies the work and does not give it its name. */
const BESIDE = new Set(["explanation", "notes", "readme", "sources", "supporting-files"]);
const stemOf = (name: string) => name.replace(/\..*$/, "").toLowerCase();
/** What people deliver, in the word of the agreement: a design, a page, a report. */
export function noun(deliverables: { name: string; format: string }[] | undefined): [one: string, many: string] {
  const main = deliverables?.filter(each => !BESIDE.has(stemOf(each.name))) ?? [], first = main[0];
  if (!first || (main.length > 1 && main.some(each => each.format === "change-set" || stemOf(each.name) !== stemOf(first.name)))) return ["delivery", "deliveries"];
  if (first.format === "change-set") return ["change", "changes"];
  const stem = stemOf(first.name);
  return NOUNS.has(stem) ? [stem, stem === "summary" ? "summaries" : `${stem}s`] : ["delivery", "deliveries"];
}
/** An address as people compare it: how it begins and how it ends. */
export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;
/** Which chain holds the money. */
export const networkOf = (chainId: number) => chainId === 31337 ? "a local test network" : chainId === 84532 ? "the test network Base Sepolia" : `chain ${chainId}`;
/** "a design", "an answer" */
export const article = (word: string) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
