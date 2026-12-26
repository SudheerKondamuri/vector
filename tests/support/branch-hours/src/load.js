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
  for (let index = 1; index < found.length; index++) {
    const [before, after] = [found[index - 1], found[index]];
    if (after.start < before.end) throw new Error(`${where}: ${before.start}-${before.end} and ${after.start}-${after.end} overlap.`);
  }
  return found;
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
    const exceptions = Object.fromEntries(Object.entries(branch.exceptions ?? {}).map(([date, list]) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${id}: "${date}" is not a date such as 2027-03-26.`);
      return [date, periods(list, `${id}, ${date}`)];
    }));
    return [id, { name: branch.name, hours, exceptions }];
  }));
}

export const readBranches = path => loadBranches(readFileSync(path, "utf8"));
