/**
 * What the demonstration tasks (scripts/competitive-seed.mjs) and the acceptance scenarios are about: small projects with a real defect
 * or problem, documents and data with a real question, and honest and faulty answers to them. Every text is the same in each run.
 */
import { resolve } from "node:path";

export const ROUTES = resolve("tests/support/delivery-routes");
export const LEDGER = resolve("tests/support/ledger-project");

/** The same numbers every time, without a table of them. */
export function numbers(seed) {
  let state = seed;
  return limit => { state = (state * 48_271) % 2_147_483_647; return state % limit; };
}

export const SCORER = `// Prints the length of the planned round in metres. Exit code 1 means: this is not a round through all stops.
import { readFileSync } from "node:fs";

const { depot, stops } = JSON.parse(readFileSync("stops.json", "utf8"));
const refuse = reason => { console.log(reason); process.exit(1); };
let order;
try { order = JSON.parse(readFileSync(process.argv[2], "utf8")); } catch { refuse("The output is not JSON."); }
if (!Array.isArray(order) || order.length !== stops.length || new Set(order).size !== stops.length || !order.every(index => Number.isInteger(index) && index >= 0 && index < stops.length)) refuse("The output does not visit every stop exactly once.");
let at = depot, total = 0;
for (const index of order) { total += Math.hypot(at[0] - stops[index][0], at[1] - stops[index][1]); at = stops[index]; }
console.log((total + Math.hypot(at[0] - depot[0], at[1] - depot[1])).toFixed(2));
`;
/** The stops of a day, and a round that visits them in the order of the list. */
const stops = (next => Array.from({ length: 120 }, () => [next(9000), next(6000)]))(numbers(20_261_225));
export const STOPS = JSON.stringify({ depot: [4500, 3000], stops });
export const STOPS_IN_ORDER = JSON.stringify([...stops.keys()]);
export const NEAREST = `import { distance } from "./distance.js";

/** Always drives to the nearest stop that is left. */
export function plan(depot, stops) {
  const left = new Set(stops.keys());
  const order = [];
  for (let at = depot; left.size; at = stops[order.at(-1)]) {
    let next = -1;
    for (const index of left) if (next < 0 || distance(at, stops[index]) < distance(at, stops[next])) next = index;
    order.push(next);
    left.delete(next);
  }
  return order;
}
`;
export const IMPROVED = `${NEAREST.replace("export function plan", "function nearest")}
/** Turns parts of the round around for as long as that makes it shorter. */
export function plan(depot, stops) {
  const order = nearest(depot, stops);
  const at = position => position < 0 || position >= order.length ? depot : stops[order[position]];
  for (let improved = true; improved;) {
    improved = false;
    for (let from = 0; from < order.length - 1; from++) for (let to = from + 1; to < order.length; to++) {
      const before = distance(at(from - 1), at(from)) + distance(at(to), at(to + 1));
      const after = distance(at(from - 1), at(to)) + distance(at(from), at(to + 1));
      if (after >= before - 1e-9) continue;
      order.splice(from, to - from + 1, ...order.slice(from, to + 1).reverse());
      improved = true;
    }
  }
  return order;
}
`;
export const PLACES = [["Station square", 120, 171], ["Library", 40, 66], ["Market hall", 60, 58], ["Sports centre", 80, 31]];
export const COUNTS = `place,stands,bicycles\n${PLACES.map(row => row.join(",")).join("\n")}\n`;
/** Every number in it can be checked against the counts. */
export const REPORT = `# Summary

The council can pay for 60 more stands this year. The counts show one place where bicycles already stand on the pavement in large numbers, one smaller place with the same problem, and two places with room to spare. We recommend 45 stands at the station square and 15 at the library, and none at the market hall or the sports centre.

# Findings

The count of 14 May covers four places with 300 stands and 326 bicycles in total.

| Place | Stands | Bicycles | Bicycles per stand |
|---|---|---|---|
${PLACES.map(([place, stands, bicycles]) => `| ${place} | ${stands} | ${bicycles} | ${(bicycles / stands).toFixed(2)} |`).join("\n")}

The station square is short of 51 stands and the library of 26. Together they miss 77 stands, which is more than the 60 that can be paid for. The market hall is nearly full, with two free stands at the time of the count. The sports centre used fewer than half of its 80 stands. Its need may be higher on weekends, which this count does not show, because it was made on a Thursday.

Dividing the 60 stands in proportion to what is missing would give 40 to the station and 20 to the library. The library can hold only 15 more on its forecourt without closing the entrance for deliveries, as the site plan notes. The remaining five are better used at the station, where the shortage stays larger after either division.

# Recommendation

Build 45 stands at the station square and 15 at the library. After that the station is short of 6 stands and the library of 11 at the same demand. Count again on a Saturday before deciding about the sports centre, and once more in autumn, because new stands attract riders who did not come by bicycle before.

What would change this recommendation: a weekend count at the sports centre above 80 bicycles, or a delivery entrance at the library that can move. Neither is likely to change the first place of the station square, which would need 51 stands even if every other place needed none.

# Sources

1. counts.csv, supplied with this task: count of 14 May at four places.
2. division.csv in the supporting files: the calculation behind both ways to divide 60 stands.
3. site-notes.txt in the supporting files: free space per forecourt, taken from the site plan that the counts refer to.
`;

/** Two correct but different solutions of the same defect, which spans src/money.js and src/invoice.js. */
export const SOLUTIONS = {
  first: {
    "src/money.js": text => text.replace("return Math.floor((cents * basisPoints) / 10_000);", "const exact = (cents * basisPoints) / 10_000;\n  return Math.sign(exact) * Math.round(Math.abs(exact));"),
    "src/invoice.js": text => text.replace("  let tax = 0;\n", "").replace("    const reduced = line - share(line, discount);\n    net += reduced;\n    tax += share(reduced, rateFor(country));\n", "    net += line - share(line, discount);\n").replace("  return {", "  const tax = share(net, rateFor(country));\n  return {"),
  },
  second: {
    "src/rounding.js": () => "/** Rounds half away from zero. */\nexport const nearest = value => Math.sign(value) * Math.round(Math.abs(value));\n",
    "src/money.js": text => `import { nearest } from "./rounding.js";\n\n${text.replace("Math.floor(", "nearest(")}`,
    "src/invoice.js": text => text.replace("  let tax = 0;\n", "").replace("    tax += share(reduced, rateFor(country));\n", "").replace("  return {", "  const tax = share(net, rateFor(country));\n  return {"),
  },
};
export const TESTS = `import assert from "node:assert/strict";
import { test } from "node:test";
import { total } from "../src/index.js";

test("rounds the tax once for the whole invoice", () => {
  assert.equal(total({ country: "DE", lines: [{ quantity: 1, price: 3 }, { quantity: 1, price: 3 }, { quantity: 1, price: 3 }] }).tax, 2);
});

test("a credit note cancels its invoice", () => {
  const [invoice, credit] = [1, -1].map(quantity => total({ country: "FR", lines: [{ quantity, price: 1998 }] }));
  assert.equal(invoice.gross + credit.gross, 0);
});
`;

// ── Data and documents of the demonstration tasks ──────────────────────────────────────────────────────────────────────────

/** The sheets of the people who counted, as they came in: places written in several ways, and three sections counted twice. */
export const TALLIES = `time,place,section,bicycles,remark
08:04,Station square,A,24,
08:08,station sq.,B,19,
08:12,Station Square,C,27,"gate closed, counted from outside"
08:14,Station Square,C,31,again from inside the gate
08:19,station sq.,D,17,
08:23,Station square,E,22,
08:27,Station square,F,28,two of them without a saddle
08:33,STATION SQUARE,G,30,
08:58,Library,A,12,
09:02,Public library,A,21,again after the reading group arrived
09:06,Library,B,18,
09:11,Library,C,27,
09:47,Market hall,A,16,
09:52,Market-hall,B,23,
09:58,market hall,C,19,one cargo bicycle
10:51,Sports centre,A,9,
10:58,Sports center,B,11,
11:05,Sports centre,B,14,again after the rain
11:09,Sports centre,C,8,
`;
export const STANDS = `place,stands\n${PLACES.map(([place, stands]) => `${place},${stands}`).join("\n")}\n`;
/** Adds up every row, so three sections count twice. */
export const HASTY_COUNTS = "place,stands,bicycles\nStation square,120,198\nLibrary,40,78\nMarket hall,60,58\nSports centre,80,42\n";
export const HASTY_NOTES = `# Method

I read tallies.csv row by row, brought every spelling to the name used in stands.csv and added up the bicycles for each place.

# Corrections

Station sq. and STATION SQUARE became Station square, Public library became Library, Market-hall became Market hall, and Sports center became Sports centre. Nothing else had to be changed.
`;
export const COUNT_NOTES = `# Method

I brought every spelling to the name used in stands.csv. Then I kept one row for each section of a place, the one with the latest time, and added up the bicycles.

# Corrections

Three sections were counted twice, and the later count is used: Station square C has 31 bicycles instead of 27, Library A has 21 instead of 12, and Sports centre B has 14 instead of 11. Without that the totals would be too high by 50 bicycles.

Four places were written in more than one way. All of them could be matched without doubt.
`;
/** What REPORT names as its supporting files. */
export const SUPPORTING_FILES = {
  "division.csv": "place,missing,in proportion,recommended\nStation square,51,40,45\nLibrary,26,20,15\n",
  "site-notes.txt": "Library forecourt: room for 15 stands beside the delivery entrance.\n",
};
/** Its shortage at the library rests on an assumption that it names. Whether that is allowed is for people to decide. */
export const BOLD_REPORT = `# Summary

Build 30 stands at the library and 30 at the station square. The library is the smaller place, and new stands change more there.

# Findings

The count of 14 May shows 171 bicycles at 120 stands on the station square, and 66 bicycles at 40 stands at the library. The market hall has 58 bicycles at 60 stands and the sports centre 31 at 80.

We keep five stands at every place free for visitors who come during the day. This is our assumption, because the count was made in the morning. With it the library is short of 31 stands and the station square of 56. The market hall would be short of 3, and the sports centre has plenty.

Relative to its size the library is the worst place in the city: for every stand there are 1.65 bicycles. At the station square it is 1.43.

# Recommendation

Give 30 stands to the library and 30 to the station square. That nearly closes the gap at the library, and halves the one at the station square. If the library forecourt cannot hold 30 stands, the others can stand along its side wall. The market hall needs nothing this year, because three missing stands are not worth a building site. The sports centre can give up stands before it gets new ones.

# Sources

1. counts.csv, supplied with this task.
2. notes.md, supplied with this task, for how the count was corrected.
`;

export const SHOP_FACTS = `# Facts for the page about bicycle repairs

- Address: 14 Mill Lane. Open Tuesday to Friday from 9:00 to 18:00 and Saturday from 9:00 to 14:00. Closed on Sunday and Monday.
- Punctures and brake pads: no appointment, done while the customer waits, usually within 30 minutes.
- Small service, 45: brakes, gears, tyres and lights checked and adjusted. Takes one working day.
- Full service, 95: the small service, and wheels trued, bearings greased, chain cleaned or replaced. Takes three working days.
- Puncture 12, brake pads 18 per wheel. Tubes and pads are included. Other parts cost extra.
- If a repair costs more than agreed, we call before we go on.
- Six months of guarantee on our work. Parts that wear out are not covered.
- E-bicycles: yes, except motor and battery. Those go to the manufacturer.
- Four loan bicycles, 8 per day. Book them together with the service.
- We send a message when the bicycle is ready.
`;
export const SHOP_PAGE = `# Bicycle repairs at 14 Mill Lane

A flat tyre, a noisy brake or a bicycle that slept through the winter: bring it in, and we will tell you what it needs and what it costs before we start.

## What we do

**While you wait.** Punctures and brake pads need no appointment and are usually done within 30 minutes.

**Small service.** We check and adjust brakes, gears, tyres and lights. It takes one working day.

**Full service.** Everything in the small service, and we true the wheels, grease the bearings and clean or replace the chain. It takes three working days.

We repair e-bicycles too. Only the motor and the battery go to the manufacturer.

## What it costs

| Work | Price |
|---|---|
| Puncture, with a new tube | 12 |
| Brake pads, per wheel | 18 |
| Small service | 45 |
| Full service | 95 |

Other parts cost extra. If a repair turns out to cost more than we agreed, we call you before we go on. Our work has six months of guarantee, except for parts that wear out.

## Good to know

You need a bicycle in the meantime? We have four to lend, for 8 per day. Please book one together with your service. We send you a message as soon as yours is ready.

We are open Tuesday to Friday from 9:00 to 18:00 and Saturday from 9:00 to 14:00. On Sunday and Monday we are closed.
`;
/** Reads well, and promises three things that the shop does not offer. */
export const SHOP_PAGE_FAULTY = `# Your bicycle in the best hands

Welcome to the friendliest bicycle workshop in the city! Our experienced team loves bicycles as much as you do, and no job is too small or too large for us.

## What we do

From the quick puncture to the complete overhaul, we take care of everything, including motors and batteries of all e-bicycle brands. Small repairs are done while you wait. A small service takes one working day, a full service takes three.

## What it costs

A puncture costs 12, new brake pads 18, a small service 45 and a full service 95. All parts are included, so there are no surprises when you pick your bicycle up.

## Good to know

While we work on your bicycle you ride one of ours, free of charge. Our work comes with six months of guarantee. We are at 14 Mill Lane and open from Tuesday to Saturday. Just drop in, we are looking forward to meeting you and your bicycle!
`;

export const GUIDE_PROPOSALS = {
  "operator-a": `I would first follow the README on a machine without anything installed and write down every question it leaves open. The guide then answers these questions in the order in which they come up.

Outline: what you need, the first invoice from the command line, the same invoice from your own code, how rounding works with one example that surprises people, and what the three most likely error messages mean.

Every command in the guide will have been run on the version you attached, with its real output below it. I need about three hours.`,
  "operator-b": `One page, five steps, no theory: install Node.js, get the folder, write invoice.json, run the command, read the result. A box at the end links to docs/rounding.md for people who want to know more.

I have written guides like this for two other command line tools. You get it today.`,
};

const CUSTOMERS = ["Alder & Sons", "Blue Door Books", "Canal Cafe", "Dune Cycling Club", "Eastside School", "Fern Garden Centre", "Gable Architects", "Harbour Couriers", "Iris Flowers", "Juniper Hotel", "Kiln Pottery", "Lantern Theatre",
  "Maple Street Clinic", "North Pier Rowing", "Old Mill Bakery", "Park Rangers", "Quayside Rentals", "Riverbank Hostel"];
/** A month of the web shop, exported twice in places: 2,400 orders, some rows repeated, names as people typed them. */
export function shopOrders() {
  const next = numbers(20_260_514);
  const rows = [];
  for (let id = 48_001; id <= 50_400; id++) {
    const name = CUSTOMERS[Math.min(next(CUSTOMERS.length), next(CUSTOMERS.length))];
    const typed = [name, name, name, name.toUpperCase(), name.toLowerCase(), ` ${name}`, `${name} `][next(7)];
    const status = ["paid", "paid", "paid", "paid", "pending", "refunded", "cancelled"][next(7)];
    const minute = Math.floor((id - 48_001) * 18.2) + next(18);
    const row = [id, new Date(Date.UTC(2026, 4, 1, 0, minute)).toISOString().slice(0, 16), typed, 450 + next(400) * 25, status].join(",");
    rows.push(row);
    if (next(50) === 0) rows.push(row);
  }
  return `order_id,ordered_at,customer,amount_cents,status\n${rows.join("\n")}\n`;
}
/** The right answer to "Summarize paid orders by customer". */
export function summarizeOrders(csv) {
  const seen = new Set(), totals = new Map();
  for (const line of csv.trim().split("\n").slice(1)) {
    const [id, , typed, cents, status] = line.split(",");
    if (seen.has(id)) continue;
    seen.add(id);
    if (status !== "paid") continue;
    const customer = typed.trim().toUpperCase();
    const { orders = 0, totalCents = 0 } = totals.get(customer) ?? {};
    totals.set(customer, { orders: orders + 1, totalCents: totalCents + Number(cents) });
  }
  return { customers: [...totals].sort(([a], [b]) => a < b ? -1 : 1).map(([customer, sums]) => ({ customer, ...sums })) };
}

export const DELIVERY_TERMS = `# General terms of delivery

1. Delivery shall be deemed effected upon tender of the goods at the address designated by the purchaser, irrespective of the presence of the latter. Should tender prove impossible, the goods shall be deposited at the nearest collection point, whereof the purchaser shall be notified, for a period not exceeding seven (7) days, upon the expiry of which they shall be returned.

2. Orders the value whereof attains or exceeds sixty (60) shall be exempt from charges for carriage. In all other cases a flat charge of four point ninety (4.90) shall be levied. Consignments comprising a complete bicycle are subject, notwithstanding the foregoing, to a charge of twenty-nine (29).

3. Periods stated for delivery, being ordinarily two (2) to four (4) working days, are non-binding save where a date has been expressly confirmed in writing.

4. Visible damage to the packaging is to be noted with the carrier. Defects of the goods themselves shall be notified within fourteen (14) days of receipt. Statutory rights of the purchaser remain unaffected thereby.

5. The purchaser may withdraw from the contract within thirty (30) days of receipt without stating reasons. The cost of return is borne by the vendor, with the exception of complete bicycles, in respect of which it is borne by the purchaser.
`;

/** Rounds as the rules say, but still for every line and not once for the invoice. The project's own tests do not notice. */
export const SHALLOW = { "src/money.js": SOLUTIONS.first["src/money.js"] };
/** What participants do not get: a test, an invoice, and what the command line tool must print for it. */
export const HIDDEN_TEST = TESTS.replace("quantity: 1, price: 3 }, { quantity: 1, price: 3 }, { quantity: 1, price: 3 }", "quantity: 1, price: 4 }, { quantity: 2, price: 4 }");
export const HIDDEN_INVOICE = JSON.stringify({ country: "DE", lines: [{ quantity: 1, price: 3 }, { quantity: 1, price: 3 }, { quantity: 1, price: 3 }] });
export const HIDDEN_TOTALS = "Net   0.09\nTax   0.02\nGross 0.11\n";

// ── A design judged by people ────────────────────────────────────────────────────────────────────────────────────────
export const SYMBOL_TASK = {
  objective: "Passengers should see at a glance that this carriage is for reading, working and resting. The symbol goes on the doors, on the seat plan in our app and on paper tickets, where it is five millimetres wide.",
  scope: "A square picture of 512 x 512 pixels with at most two colours and without words. We invite people to be quiet. We do not forbid anything, so it must not look like a prohibition sign.",
};
export const SYMBOL_NOTES = {
  reading: "The symbol shows what people do in this carriage: somebody sits and reads. It consists of one circle and two pages, so it stays clear at five millimetres and can be cut from foil or stamped. The two colours are the blue of the doors and the cream of the seat plan. It works in one colour on tickets, because the shapes do not touch.\n",
  hush: "A finger on the lips is understood in every country. I drew only a face, two eyes, a mouth and the finger, so that it can be recognised from the platform. The ring around it makes people look at it. On tickets the symbol can be printed in one colour, because the finger is separated from the face by a light edge.\n",
  hushWithoutRing: "Without the red ring the face now invites instead of forbidding. A finger on the lips is understood in every country. The yellow makes the face friendly and helps people find the door from the platform. The finger keeps its dark edge, so that it can also be recognised on a small ticket.\n",
  forbidden: "What disturbs people most is the telephone, so the symbol names it. A red ring with a bar is the best known sign there is. Everybody understands it without reading, in any country, and it needs no explanation on the door, in the app or on the ticket. The shapes are simple enough for print and foil.\n",
};
