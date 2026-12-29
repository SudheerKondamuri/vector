import { now } from "../data";
import type { Course, Hold, Lane, Sign, Thread } from "./course";
import type { Row } from "./say";

/**
 * Invented agreements. They only exist to judge how the pages work when somebody has very many of them, and the pages say so.
 * Everything else in this prototype was recorded from a real run.
 */
const TITLES = `Translate the safety leaflet into Polish|Find duplicate records in the customer list|Shorten the build of the mobile app|Read 40 handwritten order forms|Draw icons for the ticket machine|Check the sources of the annual report|Forecast the bread orders for February|Port the date library to the new runtime|Write captions for 25 archive photos|Sort 3,000 support mails by topic|Find a faster order for the picking list|Describe the museum rooms in plain words|Clean the addresses of the members|Set the timetable as a printable page|Explain the new pension rules on two pages|Test the booking form with a screen reader|Rebuild the colour table for print|Summarise the council minutes of 2026|Make the image search twice as fast|List every licence in the project|Compare three offers for heat pumps|Draw a map of the quiet cycle routes|Fix the rounding in the tax export|Write alt text for the product photos|Plan the shifts for the spring fair|Extract the tables from 60 PDF files|Name the new regional train|Merge two versions of the price list|Check the statistics in chapter four|Turn the interview into an article|Find out why the nightly job is late|Design a sign for the water fountain|Label 500 pictures of road damage|Write the terms of the photo contest|Reduce the memory use of the importer|Collect opening hours of 90 libraries|Review the wording of the cookie notice|Predict the free places in the car park`.split("|");
const DAY = 86_400_000;

function dice(seed: number) { let value = seed * 2654435761 >>> 0; return () => { value = Math.imul(value ^ value >>> 15, 2246822519) + 0x9e3779b9 >>> 0; return (value ^ value >>> 13) >>> 0; }; }

let made: Row[] | null = null;
export function invented(): Row[] {
  if (made) return made;
  made = TITLES.map((title, index): Row => {
    const roll = dice(index + 7), pick = (from: number, to: number) => from + roll() % (to - from + 1), at = (days: number) => new Date(now + days * DAY).toISOString();
    const id = `invented-${index}`, stage = [1, 1, 1, 2, 3, 3, 4, 5, 5][pick(0, 8)], capacity = pick(1, 5), size = pick(2, 5), people = pick(0, size), role = (["sponsor", "sponsor", "participant", "reviewer"] as const)[pick(0, 3)];
    const needs = Array.from({ length: size }, (_, need) => ({ id: `r${need}`, stage: need < people ? 3 as const : 2 as const, text: "" })), judged = people > 0;
    const came = stage === 1 ? pick(0, capacity) : pick(1, capacity), turn = role === "sponsor" && stage === 3 && judged && pick(0, 2) === 0 ? 3 : null, winner = stage >= 4 ? pick(0, came - 1) : -1;
    const lanes = Array.from({ length: stage > 2 ? came : capacity }, (_, lane): Lane => {
      const free = lane >= came, fails = !free && lane !== winner && pick(0, 4) === 0, ahead = lane === winner;
      const threads = needs.map((need, order): Thread => ({ id: need.id, stage: need.stage, hold: free || stage === 1 ? "none" : fails && order === size - 1 ? "failed" : need.stage === 2 || stage > 3 ? "passed" : "waiting" as Hold }));
      const at2: Sign = fails && !judged ? "failed" : "passed", signs: Lane["signs"] = free ? { 1: "free" } : stage === 1 ? { 1: "arrived" } : { 1: "arrived", 2: at2 };
      if (!free && stage > 2 && at2 === "passed") signs[3] = fails ? "failed" : stage === 3 ? "waiting" : ahead ? "passed" : "aside";
      if (ahead) { signs[4] = stage === 4 ? "waiting" : "passed"; if (stage === 5) signs[5] = "paid"; }
      return { id: `l${lane}`, name: `Participant ${lane + 1}`, yours: role === "participant" && lane === 0 && !free, ahead, signs, threads, at: free ? null : at(-pick(1, 5)) };
    });
    const work = stage === 1 ? pick(1, 9) : -pick(1, 3), decision = work + (stage === 3 ? 4 : 2), objections = decision + 2 + (stage >= 4 ? -1 : 0), payout = stage === 5 ? -1 : Math.max(objections + 1, stage === 4 ? 1 : 0);
    const course: Course = { lanes, needs, terms: "open", turn, now: stage === 2 ? 1 : stage }, amount = pick(3, 48) * 5;
    const free = capacity - came, says = stage === 1 ? came ? `${came} in. ${free ? `${free} ${free === 1 ? "place is" : "places are"} free.` : "Every place is taken."}` : `Open. Nobody has started, and ${free === 1 ? "one place is" : `${free} places are`} free.`
      : stage === 2 ? "Vector checks what came in." : stage === 3 ? turn ? `${came} ${came === 1 ? "waits" : "wait"} for your decision.` : role === "sponsor" ? "Everything is judged." : "The sponsor decides." : stage === 4 ? "The winner is chosen. Others can still object." : "Paid. The work is yours to use.";
    return { id, invented: true, seal: Array.from({ length: 64 }, () => (roll() % 16).toString(16)).join(""), title, role, phase: stage === 5 ? "paid" : stage === 1 ? "open" : "sponsor-review", funds: stage === 5 ? "paid" : "in escrow", says, course, turn: Boolean(turn), due: turn ? at(decision) : null,
      reward: { atomic: String(amount * 1_000_000), display: `${amount}.00 TEST`, symbol: "TEST", decimals: 6 },
      dates: { opened: at(-pick(4, 12)), work: at(work), decision: at(decision), objections: at(objections), payout: at(payout) } };
  });
  return made;
}
