import { isOpen, nextChange } from "./hours.js";

const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** What the screen at the door says at a time such as "2027-03-03T10:15". */
export function sentence(branch, at) {
  const state = isOpen(branch, at) ? "open" : "closed";
  const change = nextChange(branch, at);
  if (!change) return `${branch.name} is ${state}.`;
  const [date, time] = change.at.split("T");
  const day = date === at.split("T")[0] ? "" : ` on ${NAMES[new Date(`${date}T00:00:00Z`).getUTCDay()]}`;
  return `${branch.name} is ${state} until ${time}${day}.`;
}
