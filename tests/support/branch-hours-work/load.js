import { readFileSync } from "node:fs";
import { CORE_SCHEMA, load } from "js-yaml";

export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const PERIOD = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

/** `["09:00-13:00", "14:00-18:00"]` as periods in the order of the day. */
function periods(list, where) {
  if (!Array.isArray(list)) throw new Error(`${where}: write the hours as a list, for example ["09:00-18:00"].`);
  const found = list.map(text => {
    if (typeof text !== "string" || !PERIOD.test(text)) throw new Error(`${where}: "${text}" is not a period such as 09:00-18:00.`);
    const [start, end] = text.split("-");
    return { start, end };
  }).sort((one, other) => one.start.localeCompare(other.start));
  separate(found.map(period => ({ period, day: 0 })), where);
  return found;
}

const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Refuses periods that overlap. `day` counts from the first day, and `round` is the length of the week after which they repeat. */
function separate(list, where, round = Infinity) {
  const times = list.map(({ period, day }) => {
    const from = day * 1440 + minutes(period.start);
    return { period, from, to: day * 1440 + minutes(period.end) + (period.end <= period.start ? 1440 : 0) };
  });
  times.forEach((before, index) => {
    const after = times[index + 1] ?? (index > 0 && Number.isFinite(round) ? { ...times[0], from: times[0].from + round } : null);
    if (after && after.from < before.to) {
      throw new Error(`${where}: ${before.period.start}-${before.period.end} and ${after.period.start}-${after.period.end} overlap.`);
    }
  });
}

/** The branches in a YAML text by their short names. Throws an error that a librarian can act on. */
export function loadBranches(text) {
  // Dates stay text with this schema, so nobody has to quote them.
  const file = load(text, { schema: CORE_SCHEMA });
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("The file has no branches.");
  return Object.fromEntries(Object.entries(file).map(([id, branch]) => {
    if (typeof branch?.name !== "string") throw new Error(`${id}: the name is missing.`);
    const unknown = Object.keys(branch.hours ?? {}).find(day => !DAYS.includes(day));
    if (unknown) throw new Error(`${id}: "${unknown}" is not a day. Use ${DAYS.join(", ")}.`);
    const hours = Object.fromEntries(DAYS.map(day => [day, periods(branch.hours?.[day] ?? [], `${id}, ${day}`)]));
    separate(DAYS.flatMap((day, index) => hours[day].map(period => ({ period, day: index }))), id, 7 * 1440);
    const exceptions = Object.fromEntries(Object.entries(branch.exceptions ?? {}).map(([date, list]) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${id}: "${date}" is not a date such as 2027-03-26.`);
      return [date, periods(list, `${id}, ${date}`)];
    }));
    return [id, { name: branch.name, hours, exceptions }];
  }));
}

export const readBranches = path => loadBranches(readFileSync(path, "utf8"));
