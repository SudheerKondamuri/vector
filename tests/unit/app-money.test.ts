import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { Row } from "../../lib/app-data/board";
import { fundsOf } from "../../lib/app-data/funds";
import { didWhat, drawingOf, HEAD, inEscrow, piecesOf, plain, says, shown, STEP, sumOf, tableOf, TIGHT, unitOf, type Piece } from "../../lib/app-data/money";
import type { MoneyEntry } from "../../lib/app-data/types";
import type { Phase } from "../../lib/competitive/lifecycle";

const NOW = Date.parse("2026-05-14T12:00:00Z"), TOKEN = { symbol: "TEST", decimals: 6 }, unit = (whole: number) => String(Math.round(whole * 1e6));
const row = (id: string, phase: Phase, worth: string | null, more: Partial<Row> = {}): Row => ({ id, title: `Agreement ${id}`, role: "sponsor", phase, group: ["paid", "refunded", "timeout-refunded", "abandoned"].includes(phase) ? "over" : phase === "draft" ? "draft" : "running", seal: null,
  reward: worth === null ? null : { atomic: worth, display: "", symbol: "TEST", decimals: 6 }, funds: fundsOf({ phase }), says: "", course: { lanes: [], needs: [], terms: "fixed", turn: null, now: 1 } as unknown as Row["course"], items: [], turn: false, due: null,
  dates: { work: "", decision: "", objections: "", payout: "2026-05-20T10:00:00Z" }, people: 0, line: null, place: null, ...more });
const entry = (taskId: string, event: string, recordedAt: string, more: Partial<MoneyEntry> = {}): MoneyEntry => ({ taskId, title: `Agreement ${taskId}`, manifestHash: "a".repeat(64), role: "sponsor", event, transactionHash: `0x${"1".repeat(64)}`, blockNumber: "7", chainId: 31337, recordedAt, reward: { atomic: unit(12.5), display: "", ...TOKEN }, ...more });
const place = (more: object) => ({ submissionId: null, state: "active", outcome: null, ...more }) as unknown as Row["place"];
const contested = { lanes: [{ signs: ["", "", "", "", "contested", ""] }], needs: [], terms: "fixed", turn: null, now: 4 } as unknown as Row["course"];

describe("where the money is", () => {
  it("knows of every reward whether it is in escrow, moved, or not paid in", () => {
    const pieces = piecesOf([row("draft", "draft", unit(1)), row("gone", "abandoned", unit(1)), row("late", "funding-lapsed", unit(1)), row("asked", "awaiting-funding", unit(2)), row("open", "open", unit(3)), row("judged", "sponsor-review", unit(4)),
      row("objected", "challenge", unit(5), { course: contested }), row("ruled", "primary-review", unit(6)), row("final", "resolved", unit(7)), row("stuck", "resolution-overdue", unit(8)), row("paid", "paid", unit(9)), row("back", "refunded", unit(10)), row("none", "open", null)],
    [entry("paid", "paid", "2026-05-14T08:00:00Z"), entry("paid", "funded", "2026-05-01T08:00:00Z"), entry("back", "refunded", "2026-05-13T08:00:00Z")]);
    assert.deepEqual(pieces.map(piece => [piece.id, piece.state]), [["asked", "unpaid"], ["open", "held"], ["judged", "held"], ["objected", "ruling"], ["ruled", "ruling"], ["final", "ready"], ["stuck", "ready"], ["paid", "paid"], ["back", "returned"]]);
    assert.equal(plain(sumOf(pieces.filter(inEscrow)), TOKEN), "33");
    assert.equal(pieces.find(piece => piece.id === "paid")!.when, "2026-05-14T08:00:00Z");
  });
  it("shows a participant and a reviewer only what concerns them", () => {
    const as = (role: "participant" | "reviewer", id: string, phase: Phase, more: Partial<Row> = {}) => row(id, phase, unit(5), { role, ...more });
    const pieces = piecesOf([as("participant", "holds", "open", { place: place({}) }), as("participant", "delivered", "challenge", { place: place({ submissionId: "s", state: "consumed" }) }), as("participant", "left", "open", { group: "over", place: place({ state: "released" }) }),
      as("participant", "offered", "open"), as("participant", "won", "paid", { place: place({ submissionId: "s", outcome: "won" }) }), as("participant", "lost", "paid", { place: place({ submissionId: "s", outcome: "not-selected" }) }), as("reviewer", "unpaid", "awaiting-funding"), as("reviewer", "reviews", "open")], []);
    assert.deepEqual(pieces.map(piece => [piece.id, piece.state, piece.own]), [["holds", "held", false], ["delivered", "held", false], ["won", "paid", true], ["lost", "paid", false], ["reviews", "held", false]]);
  });
  it("adds up exactly, also what a floating point number cannot hold", () => {
    const pieces = piecesOf([row("a", "open", "100000000000000000000000001"), row("b", "open", "200000000000000000000000002")], []);
    assert.equal(sumOf(pieces).toString(), "300000000000000000000000003");
    assert.equal(plain(sumOf(pieces), { decimals: 18 }), "300,000,000.000000000000000003");
    assert.equal(plain(BigInt(unit(1250.5)), TOKEN), "1,250.50");
    assert.equal(plain(BigInt(unit(80)), TOKEN), "80");
  });
  it("says what happens to the money, and never that it moved when it did not", () => {
    const [open, ruled, final, stuck, asked, unseen, paid] = piecesOf([row("open", "open", unit(3)), row("ruled", "challenge", unit(5), { course: contested }), row("final", "resolved", unit(7)), row("stuck", "resolution-overdue", unit(8)), row("asked", "awaiting-funding", unit(2)), row("unseen", "funding-unconfirmed", unit(2)), row("paid", "paid", unit(9))], [entry("paid", "paid", "2026-05-02T08:00:00Z")]);
    assert.equal(says([open], NOW), "from 20 May, to the winner");
    assert.equal(says([open, { ...open, id: "b" }], NOW), "from 20 May, to the winners of two agreements");
    assert.equal(says([ruled], NOW), "after the ruling, by 20 May");
    assert.equal(says([final], NOW), "decided, and can be sent now");
    assert.equal(says([stuck], NOW), "can go back to you now");
    assert.equal(says([{ ...stuck, role: "participant" }], NOW), "can go back to the sponsor now");
    assert.equal(says([asked], NOW), "not paid in yet");
    assert.equal(says([unseen], NOW), "deposit not seen yet");
    assert.equal(says([paid], NOW), "paid out on 2 May");
    assert.equal(says([{ ...paid, role: "participant", own: true }], NOW), "paid to you on 2 May");
    assert.equal(says([{ ...paid, role: "participant" }], NOW), "paid to somebody else on 2 May");
    assert.equal(says([{ ...open, when: null }], NOW), "to the winner, when it is decided");
  });
  it("offers what the viewer can do about the money, and nothing else", () => {
    const item = (action: string, expected = true) => ({ taskId: "a", action, label: "", expected, due: null }) as unknown as Row["items"][number];
    assert.deepEqual(piecesOf([row("a", "awaiting-funding", unit(2), { items: [item("fund")] })], [])[0].act, { to: "/agreements/a/terms", text: "Pay the reward in", expected: true });
    assert.equal(piecesOf([row("a", "challenge", unit(2), { items: [item("answer-challenges")] })], [])[0].act, null);
  });
});

describe("the picture", () => {
  const piece = (id: string, amount: number, when: string | null, more: Partial<Piece> = {}): Piece => ({ id, title: id, role: "sponsor", phase: "open", amount: BigInt(unit(amount)), state: "held", when, own: false, contested: false, act: null, ...more });
  it("draws round amounts, a large sum as a thick bundle, and the smallest reward still as a line", () => {
    const pieces = [25, 60, 55, 80, 30, 45, 40, 40, 50].map((amount, at) => piece(`p${at}`, amount, null));
    assert.equal(plain(unitOf(pieces), TOKEN), "5");
    assert.deepEqual(drawingOf(pieces).bands.map(band => band.lines), [5, 12, 11, 16, 6, 9, 8, 8, 10]);
    const uneven = drawingOf([piece("large", 100_000, null), piece("small", .01, null)]);
    assert.deepEqual(uneven.bands.map(band => band.lines), [20, 1]);
    assert.equal(unitOf([piece("one", .000001, null)]).toString(), "1");
  });
  it("never lets two names or two labels touch, however many dates and small rewards there are", () => {
    const cases: Piece[][] = [Array.from({ length: 9 }, (_, at) => piece(`p${at}`, 1, `2026-06-0${at + 1}T00:00:00Z`)), [piece("a", 900, "2026-06-01T00:00:00Z"), piece("b", 1, "2026-06-02T00:00:00Z")], [piece("only", 5, "2026-06-01T00:00:00Z")],
      [piece("a", 5, null, { state: "unpaid", act: { to: "", text: "", expected: true } }), piece("b", 5, null, { state: "unpaid", act: { to: "x", text: "", expected: true } })], [piece("a", 5, "2026-06-01T00:00:00Z"), piece("b", 5, "2026-06-01T00:00:00Z", { role: "participant" }), piece("c", 5, "2026-06-01T00:00:00Z", { role: "reviewer" })]];
    for (const pieces of cases) {
      const { bands, goals, height, sources } = drawingOf(pieces);
      assert.equal(bands.length, pieces.length);
      bands.forEach((band, at) => { assert.ok(band.y - HEAD >= 0 && band.y + band.lines * STEP <= height, `${at} is inside`); if (at) assert.ok(band.y - HEAD >= bands[at - 1].y + (bands[at - 1].lines - 1) * STEP, `the name of ${at} is under the lines before it`); });
      goals.forEach((goal, at) => { assert.ok(goal.y >= 0); if (at) assert.ok(goal.y - goals[at - 1].y >= Math.max(goals[at - 1].pieces.length > 1 ? 82 : 62, goals[at - 1].lines * TIGHT), `the words of ${at} have room`); });
      assert.deepEqual(goals.flatMap(goal => goal.pieces.map(each => each.id)).sort(), pieces.map(each => each.id).sort());
      // Every line begins at its own place, and no two lines of a goal end at the same.
      for (const { side } of sources) { const begins = bands.filter(band => (band.piece.role === "sponsor" ? "yours" : "others") === side).flatMap(band => Array.from({ length: band.lines }, (_, line) => (band.from + line * TIGHT).toFixed(2))); assert.equal(new Set(begins).size, begins.length); }
      const ends = bands.filter(band => band.to !== null).flatMap(band => Array.from({ length: band.lines }, (_, line) => (band.to! + line * TIGHT).toFixed(2))); assert.equal(new Set(ends).size, ends.length);
    }
  });
  it("keeps apart what comes from the viewer and what comes from others, and leads no line to money that is not paid in", () => {
    const { sources, bands, goals } = drawingOf([piece("mine", 5, "2026-06-01T00:00:00Z"), piece("asked", 5, null, { state: "unpaid" }), piece("work", 5, "2026-06-01T00:00:00Z", { role: "participant" })]);
    assert.deepEqual(sources.map(source => source.side), ["yours", "others"]);
    assert.deepEqual(bands.map(band => [band.piece.id, band.to === null]), [["mine", false], ["asked", true], ["work", false]]);
    assert.equal(goals.length, 3);
    assert.ok(sources[0].y < sources[1].y);
  });
  it("shows the next ten, the rest as one, and only what ended lately", () => {
    const running = Array.from({ length: 40 }, (_, at) => piece(`r${String(at).padStart(2, "0")}`, 2, new Date(NOW + (40 - at) * 86_400_000).toISOString()));
    const ended = [1, 2, 3, 4, 50].map(days => piece(`e${days}`, 1, new Date(NOW - days * 86_400_000).toISOString(), { state: "paid", phase: "paid" }));
    const all = shown([...running, ...ended, piece("old", 1, null, { state: "paid", phase: "paid" })], NOW);
    assert.deepEqual(all.slice(0, 3).map(each => each.id), ["e3", "e2", "e1"]);
    assert.deepEqual(all.slice(3, 13).map(each => each.id), running.slice(-10).reverse().map(each => each.id));
    assert.deepEqual([all.length, all[13].title, all[13].more, plain(all[13].amount, TOKEN)], [14, "30 more agreements", 30, "60"]);
    assert.match(says([all[13]], NOW), /^later, from \d+ May$/);
    // Eleven are drawn as they are: one alone would not be shorter as "one more".
    assert.equal(shown(running.slice(0, 11), NOW).length, 11);
  });
});

describe("the list of transactions", () => {
  it("says what each one did for this reader", () => {
    const of = (event: string, role: "sponsor" | "participant" | "reviewer", won?: boolean) => didWhat({ event, role }, won);
    assert.equal(of("paid", "sponsor"), "Paid to the winner");
    assert.equal(of("paid", "participant", true), "Paid to you");
    assert.equal(of("paid", "participant", false), "Paid to somebody else");
    // Whether an old one was won may not be known any more.
    assert.equal(of("paid", "participant"), "Paid to the winner");
    assert.equal(of("refunded", "sponsor"), "Back to you, nothing met the requirements");
    assert.equal(of("timeout-refunded", "reviewer"), "Back to the sponsor, nobody settled it in time");
    assert.equal(of("unresolved", "sponsor"), of("timeout-refunded", "sponsor"));
  });
  it("saves a table that a spreadsheet reads, and that cannot run what somebody wrote into a title", () => {
    const table = tableOf([{ ...entry("a", "paid", "2026-05-14T08:00:00Z", { title: '=HYPERLINK("http://x.test","Click")', reward: { atomic: unit(1250.5), display: "", ...TOKEN } }), what: "Paid to the winner" }, { ...entry("b", "funded", "2026-05-13T08:00:00Z", { title: "Orders, \"March\"" }), what: "Paid into escrow" }]).split("\r\n");
    assert.equal(table.length, 3);
    assert.equal(table[1].split(",")[2].startsWith(`"'=HYPERLINK`), true);
    // Wherever a spreadsheet splits a line, no part of a title begins like a formula.
    for (const title of ["x;=1+1;y", "x\t=1+1", "x\r\n=1+1", "  =1+1", "@SUM(1)", "+1", "-1", "\uff1d1+1", "x\u2028=1+1", ";;=1+1", "\t@x"]) {
      const lines = tableOf([{ ...entry("a", "paid", "2026-05-14T08:00:00Z", { title }), what: "Paid" }]).split("\r\n"), cell = lines[1].split('","')[2];
      assert.equal(lines.length, 2, title);
      for (const part of cell.split(/[;\t\r\n\u2028]/)) assert.doesNotMatch(part, /^\s*[=+\-@\uff1d\uff0b\uff0d\uff20]/, title);
    }
    assert.ok(table[1].includes('"1250.50"'));
    assert.ok(table[2].includes('"Orders, ""March"""'));
    assert.ok(table[2].endsWith(`"0x${"1".repeat(64)}","7","31337"`));
  });
});
