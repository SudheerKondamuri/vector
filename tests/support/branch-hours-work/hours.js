import { DAYS } from "./load.js";

const DAY = 86_400_000;
const instant = at => Date.parse(`${at}:00Z`);
const written = time => new Date(time).toISOString().slice(0, 16);

/** The periods that start on a date such as "2027-03-03". */
export const periodsOn = (branch, date) => branch.exceptions[date] ?? branch.hours[DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]];

/** The times in which the branch is open, from the day before `at` to `days` days after it. Periods that touch are one. */
function openings(branch, at, days) {
  const midnight = Math.floor(at / DAY) * DAY;
  const all = [];
  for (let day = -1; day <= days; day++) {
    const date = written(midnight + day * DAY).slice(0, 10);
    for (const { start, end } of periodsOn(branch, date)) all.push({ from: instant(`${date}T${start}`), to: instant(`${date}T${end}`) + (end <= start ? DAY : 0) });
  }
  const joined = [];
  for (const { from, to } of all.sort((one, other) => one.from - other.from)) {
    const last = joined.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else joined.push({ from, to });
  }
  return joined;
}

/** Whether the branch is open at a time such as "2027-03-03T10:15". */
export function isOpen(branch, at) {
  const time = instant(at);
  return openings(branch, time, 0).some(({ from, to }) => from <= time && time < to);
}

/** When the branch opens or closes next: `{ at: "2027-03-03T20:00", opens: false }`, or null if nothing changes for 14 days. */
export function nextChange(branch, at) {
  const time = instant(at);
  const next = openings(branch, time, 14).find(({ to }) => time < to);
  if (!next) return null;
  const opens = time < next.from;
  const change = opens ? next.from : next.to;
  return change - time <= 14 * DAY ? { at: written(change), opens } : null;
}
