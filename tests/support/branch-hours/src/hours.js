import { DAYS } from "./load.js";

const weekday = date => DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const nextDate = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The periods that start on a date such as "2027-03-03". */
export const periodsOn = (branch, date) => branch.exceptions[date] ?? branch.hours[weekday(date)];

/** Whether the branch is open at a time such as "2027-03-03T10:15". */
export function isOpen(branch, at) {
  const [date, time] = at.split("T");
  return periodsOn(branch, date).some(period => period.start <= time && time < period.end);
}

/** When the branch opens or closes next: `{ at: "2027-03-03T20:00", opens: false }`, or null. */
export function nextChange(branch, at) {
  let [date, time] = at.split("T");
  for (let day = 0; day < 14; day++) {
    for (const { start, end } of periodsOn(branch, date)) {
      if (time < start) return { at: `${date}T${start}`, opens: true };
      if (time < end) return { at: `${date}T${end}`, opens: false };
    }
    date = nextDate(date);
    time = "";
  }
  return null;
}
