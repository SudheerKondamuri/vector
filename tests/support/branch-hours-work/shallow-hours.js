import { DAYS } from "./load.js";

const weekday = date => DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
const nextDate = date => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The periods that start on a date such as "2027-03-03". */
export const periodsOn = (branch, date) => branch.exceptions[date] ?? branch.hours[weekday(date)];

const previousDate = date => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const overnight = period => period.end <= period.start;
/** The end of the period that started on the day before, if it is still running. */
const lastNight = (branch, date, time) => periodsOn(branch, previousDate(date)).find(period => overnight(period) && time < period.end);

/** Whether the branch is open at a time such as "2027-03-03T10:15". */
export function isOpen(branch, at) {
  const [date, time] = at.split("T");
  return Boolean(lastNight(branch, date, time)) || periodsOn(branch, date).some(period => period.start <= time && (overnight(period) || time < period.end));
}

/** When the branch opens or closes next: `{ at: "2027-03-03T20:00", opens: false }`, or null. */
export function nextChange(branch, at) {
  let [date, time] = at.split("T");
  const running = lastNight(branch, date, time);
  if (running) return { at: `${date}T${running.end}`, opens: false };
  for (let day = 0; day < 14; day++) {
    for (const { start, end } of periodsOn(branch, date)) {
      if (time < start) return { at: `${date}T${start}`, opens: true };
      if (overnight({ start, end })) return { at: `${nextDate(date)}T${end}`, opens: false };
      if (time < end) return { at: `${date}T${end}`, opens: false };
    }
    date = nextDate(date);
    time = "";
  }
  return null;
}
