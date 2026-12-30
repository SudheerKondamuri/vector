import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { askedOf } from "../../lib/app-data/asked";
import { ahead, hrefOf, rowsOf, verbOf, type Lists } from "../../lib/app-data/board";
import { courseOf, draw, stageOf, toneOf } from "../../lib/app-data/course";
import { fundsOf } from "../../lib/app-data/funds";
import type { AgreementLine, InboxItem, Lifecycle, ParticipationEntry, SentProposal, SettlementView, SponsoredTaskSummary } from "../../lib/app-data/types";
import type { Phase } from "../../lib/competitive/lifecycle";

const now = new Date(2026, 11, 30, 12, 0).getTime(), at = (days: number) => new Date(now + days * 86_400_000).toISOString();
const reward = { atomic: "40000000", display: "40.00 TEST", symbol: "TEST", decimals: 6 };
const life = (phase: Phase, more: Partial<Lifecycle> = {}): Lifecycle & { reward: typeof reward } => ({ phase, label: phase, terminal: ["paid", "refunded", "unresolved-refunded", "timeout-refunded", "abandoned", "funding-lapsed"].includes(phase), clock: "chain", nextDeadline: at(3), funded: true, resolution: null, reward,
  schedule: phase === "draft" ? [] : [{ stage: "submission", endsAt: at(1) }, { stage: "sponsor-review", endsAt: at(2) }, { stage: "challenge", endsAt: at(3) }, { stage: "primary", endsAt: at(4) }] as Lifecycle["schedule"], ...more });
type Review = NonNullable<AgreementLine["review"]>;
const entry = (id: string, shape: string, taste: string, more: Partial<Review["candidates"][number]> = {}): Review["candidates"][number] => ({ id, at: at(-1), eligibility: shape === "failed" || taste === "failed" ? "ineligible" : taste === "pending-human-review" ? "pending" : "eligible",
  outcomes: [{ criterion: "shape", status: shape as never }, { criterion: "taste", status: taste as never }], ...more });
const review = (candidates: Review["candidates"], more: Partial<Review> = {}): Review => ({ stage: "submission", ownSubmission: null, criteria: [{ id: "shape", method: "json-schema@1" }, { id: "taste", method: "sponsor-review@1" }], candidates,
  revisions: Object.fromEntries(candidates.map((each, index) => [each.id, [{ id: each.id, createdAt: at(-9 + index) }]])), nomination: null, current: null, resolution: null, disputes: [], ...more });
const line = (more: Partial<AgreementLine> = {}): AgreementLine => ({ taskId: "a", deliverables: [{ name: "design.png", format: "file" }], selection: { method: "sponsor-choice" }, capacity: 3, availableSlots: 3,
  criteria: [{ id: "shape", method: "json-schema@1", description: "It is square." }, { id: "taste", method: "sponsor-review@1", description: "It is clear." }], rules: { silence: "reviewer", lapses: true }, place: null, proposals: [], review: null, ...more });
const item = (action: string, more: Partial<InboxItem> = {}): InboxItem => ({ taskId: "a", title: "A symbol", role: "sponsor", action, expected: true, label: `Do ${action}`, text: `About ${action}.`, due: at(2), reward, ...more }) as InboxItem;
const lists = (more: Partial<Lists> & { line?: AgreementLine; items?: InboxItem[] }): Lists => ({ tasks: [], reservations: [], proposals: [], appointments: [], inbox: { items: more.items ?? [], incomplete: false, restored: null, lines: more.line ? [more.line] : [] }, record: {} as Lists["record"], terms: {} as Lists["terms"], ...more });
const own = (phase: Phase, more: Partial<Lifecycle> = {}): SponsoredTaskSummary => ({ id: "a", state: phase === "draft" ? "draft" : "committed", title: "A symbol", manifestHash: phase === "draft" ? null : "ab".repeat(32), createdAt: at(-9), submissions: 0, proposals: 0, lifecycle: life(phase, more), actions: {} as SponsoredTaskSummary["actions"] });
const mine = (more: Partial<ParticipationEntry> = {}, phase: Phase = "open"): ParticipationEntry => ({ id: "r", taskId: "a", title: "A symbol", manifestHash: "ab".repeat(32), payoutAddress: "0x1", createdAt: at(-2), expiresAt: at(1), state: "consumed", submissionId: "s1", revision: 1, changesRequested: false, verification: "complete", escalated: false, outcome: null, agent: null, lifecycle: life(phase), ...more }) as ParticipationEntry;
const row = (given: Parameters<typeof lists>[0]) => rowsOf(lists(given), now)[0];

const PHASES: Phase[] = ["draft", "awaiting-funding", "funding-unconfirmed", "funding-lapsed", "abandoned", "open", "sponsor-review", "challenge", "primary-review", "backup-review", "recovery-review", "resolution-overdue", "resolved", "announced", "paid", "refunded", "unresolved-refunded", "timeout-refunded"];
const HELD: Phase[] = ["open", "sponsor-review", "challenge", "primary-review", "backup-review", "recovery-review", "resolution-overdue", "resolved", "announced"];

describe("what a reviewer reads", () => {
  const seat = (role: "primary" | "backup", phase: Phase) => row({ appointments: [{ id: "a", title: "A symbol", role, accepted: at(-8), declined: null, manifestHash: "ab".repeat(32), lifecycle: life(phase) }] as unknown as Lists["appointments"], line: line() }).says;
  it("tells only somebody whose turn is still to come when it starts", () => {
    assert.match(seat("primary", "challenge"), /^Participants can object.*Your turn starts/);
    assert.match(seat("backup", "primary-review"), /^The first reviewer's turn\. Your turn starts/);
    // The clock of this computer may be behind the chain. The stage decides.
    assert.equal(seat("primary", "primary-review"), "Nothing waits for you here.");
  });
});

describe("where the money is", () => {
  it("says it once for every phase, and never two things at the same time", () => {
    for (const phase of PHASES) {
      const funds = fundsOf({ phase, nextDeadline: at(3) });
      assert.equal(funds.held, HELD.includes(phase), phase);
      assert.equal(funds.kind === "held", funds.held, phase);
      assert.match(funds.text, /\.$/, phase);
      // Nothing that is not in escrow may say that it is, and the other way round.
      assert.equal(/\b(is|lies|stays|still) (still )?in escrow\b(?! yet)/.test(funds.text), funds.held, `${phase}: ${funds.text}`);
    }
    assert.deepEqual(PHASES.filter(phase => fundsOf({ phase }).kind === "returned"), ["refunded", "unresolved-refunded", "timeout-refunded"]);
  });
  it("follows the chain where it is known, also when the phase is behind", () => {
    const settlement = (status: SettlementView["status"], state = "held", text = "Said by the server.") => ({ status, progress: { state, text } }) as unknown as SettlementView;
    assert.equal(fundsOf({ phase: "resolved" }, settlement("paid" as SettlementView["status"])).kind, "paid");
    assert.equal(fundsOf({ phase: "announced" }, settlement("refunded" as SettlementView["status"])).kind, "returned");
    assert.deepEqual([fundsOf({ phase: "open" }, settlement("waiting" as SettlementView["status"], "unread"))].map(({ held, kind, text }) => [held, kind, text]), [[false, "unknown", "Said by the server."]]);
    assert.equal(fundsOf({ phase: "open" }, settlement("waiting" as SettlementView["status"], "unconfirmed")).held, false);
    assert.deepEqual([fundsOf({ phase: "announced" }, settlement("waiting" as SettlementView["status"], "contradicted"))].map(({ held, trouble }) => [held, trouble]), [[true, true]]);
    // Before anything was paid in there is nothing to settle.
    assert.equal(fundsOf({ phase: "awaiting-funding" }, settlement("waiting" as SettlementView["status"])).kind, "none");
  });
});

describe("the line of an agreement", () => {
  const signs = (phase: Phase, given: Partial<AgreementLine>) => courseOf({ terms: line(given), review: given.review, phase }).lanes.map(lane => [lane.id, Object.values(lane.signs).join(" "), toneOf(lane)]);
  it("belongs to one of six stages in every phase", () => {
    for (const phase of PHASES) assert.ok(stageOf(phase) >= 0 && stageOf(phase) <= 5, phase);
    assert.deepEqual(signs("draft", {}), []);
    assert.deepEqual(signs("awaiting-funding", {}).map(each => each[1]), ["free", "free", "free"]);
  });
  it("shows what everybody delivered, what holds and what broke", () => {
    const both = review([entry("s1", "passed", "pending-human-review"), entry("s2", "failed", "pending-human-review")]);
    assert.deepEqual(signs("open", { review: both, availableSlots: 1 }), [["s1", "arrived passed waiting", "other"], ["s2", "arrived failed", "other"], ["free-0", "free", "free"]]);
    const [first, second] = courseOf({ terms: line(), review: both, phase: "sponsor-review" }).lanes;
    assert.deepEqual([first.threads.map(each => each.hold), second.threads.map(each => each.hold), second.name], [["passed", "waiting"], ["failed", "none"], "Participant 2"]);
  });
  it("draws no promise as broken because a machine failed or because nobody has looked yet", () => {
    for (const status of ["execution-error", "unresolved", "not-evaluated", "re-executing", "pending-human-review"]) {
      const [lane] = courseOf({ terms: line(), review: review([entry("s1", status, "pending-human-review")]), phase: "sponsor-review" }).lanes;
      assert.deepEqual([lane.threads[0].hold, Object.values(lane.signs).includes("failed")], ["waiting", false], status);
    }
  });
  it("puts the winner ahead, sets the others aside, and shows an objection until somebody rules", () => {
    const candidates = [entry("s1", "passed", "passed"), entry("s2", "passed", "passed")], dispute = { submissionId: "s2", criterion: "taste", outcome: null, lapsed: false };
    const chosen = { stage: "challenge" as const, nomination: { id: "s1", superseded: false }, current: { winner: "s1" } };
    assert.deepEqual(signs("challenge", { review: review(candidates, chosen) }), [["s1", "arrived passed passed waiting", "ahead"], ["s2", "arrived passed aside", "aside"]]);
    assert.deepEqual(signs("challenge", { review: review(candidates, { ...chosen, disputes: [dispute] }) })[1], ["s2", "arrived passed aside contested", "other"]);
    assert.deepEqual(signs("challenge", { review: review(candidates, { ...chosen, disputes: [{ ...dispute, outcome: "dismissed" }] }) })[1], ["s2", "arrived passed aside", "aside"]);
    assert.deepEqual(signs("paid", { review: review(candidates, { ...chosen, resolution: { winner: "s1" } }) })[0], ["s1", "arrived passed passed passed paid", "ahead"]);
  });
  it("tells a participant that places are taken, not by whom or how well", () => {
    const own = review([entry("s1", "passed", "pending-human-review")], { ownSubmission: "s1" });
    assert.deepEqual(courseOf({ terms: line({ availableSlots: 0 }), review: own, phase: "open" }).lanes.map(lane => [lane.name, lane.yours, Object.values(lane.signs).join(" ")]), [["Your submission", true, "arrived passed waiting"], ["Somebody else", false, "arrived"], ["Somebody else", false, "arrived"]]);
  });
  it("draws every cord with the same kind of path, so that one drawing can turn into the next", () => {
    const plan = { x: [0, 100, 200, 300, 400, 500], middle: 50, gap: 20, tight: 2, open: 5, from: 10, arrive: 8 };
    for (const phase of PHASES) for (const candidates of [[], [entry("s1", "passed", "passed")], Array.from({ length: 7 }, (_, index) => entry(`s${index}`, index % 2 ? "failed" : "passed", "pending-human-review"))]) {
      const drawing = draw(courseOf({ terms: line({ review: review(candidates) }), review: review(candidates), phase }), plan);
      for (const lane of drawing.lanes) { assert.equal(lane.threads.length, 2); for (const thread of lane.threads) assert.doesNotMatch(`${thread.d}${thread.broken ?? ""}${lane.sheath}`, /NaN|Infinity|undefined/); }
    }
  });
});

describe("the agreements of an account", () => {
  it("has one sentence for every phase and every part in it", () => {
    for (const phase of PHASES) for (const given of [{ tasks: [own(phase)] }, { reservations: [mine({}, phase)] }, { appointments: [{ id: "a", title: "A symbol", role: "primary", accepted: true, declined: null, manifestHash: "ab", lifecycle: life(phase) }] as unknown as Lists["appointments"] }]) {
      for (const each of [undefined, line({ review: review([entry("s1", "passed", "pending-human-review")], { ownSubmission: "reservations" in given ? "s1" : null }) })]) {
        const { says, funds, group } = row({ ...given, line: each });
        assert.match(says, /^[A-Z].*\.$/, `${phase}: ${says}`);
        assert.doesNotMatch(says, /undefined|null|NaN|Invalid/, `${phase}: ${says}`);
        // The list and the money say the same.
        if (/^Paid\b|you were paid/.test(says)) assert.equal(funds.kind, "paid", phase);
        if (/(came|went) back/.test(says)) assert.equal(funds.kind, "returned", phase);
        assert.equal(group === "draft", phase === "draft");
      }
    }
  });
  it("counts one agreement once, by the part that matters most", () => {
    const rows = rowsOf(lists({ tasks: [own("open")], reservations: [mine({ state: "expired", submissionId: null }), mine()], proposals: [{ taskId: "a", title: "A symbol", manifestHash: "ab", state: "open", reply: null, createdAt: at(-1), lifecycle: life("open") } as SentProposal] }), now);
    assert.deepEqual(rows.map(each => [each.id, each.role]), [["a", "sponsor"]]);
    const again = rowsOf(lists({ reservations: [mine({ state: "expired", submissionId: null }), mine({ state: "active", submissionId: null })] }), now);
    assert.deepEqual(again.map(each => [each.group, each.says]), [["running", "Your place is held. Deliver by tomorrow at 12:00."]]);
    assert.equal(row({ reservations: [mine({ state: "released", submissionId: null })] }).group, "over");
  });
  it("lists an offer until the sponsor answers it", () => {
    const sent = (state: SentProposal["state"], phase: Phase = "open") => rowsOf(lists({ proposals: [{ taskId: "a", title: "A symbol", manifestHash: "ab", state, reply: null, createdAt: at(-1), lifecycle: life(phase) }] }), now).map(each => [each.group, each.says]);
    const refused = [["over", "The sponsor did not choose your offer."]];
    // After an acceptance the place stands in the list instead.
    assert.deepEqual([sent("open"), sent("declined"), sent("accepted"), sent("open", "sponsor-review")], [[["running", "You offered to do it. The sponsor chooses by tomorrow at 12:00."]], refused, [], refused]);
  });
  it("puts what waits for the viewer first, and only what is expected counts as waiting", () => {
    const task = (id: string, phase: Phase) => ({ ...own(phase), id }), rows = rowsOf(lists({ tasks: [task("over", "paid"), task("draft", "draft"), task("runs", "open"), task("asks", "sponsor-review"), task("could", "open")],
      items: [item("judge", { taskId: "asks" }), item("commit", { taskId: "draft", expected: false }), item("judge", { taskId: "could", expected: false })] }), now);
    assert.deepEqual(rows.map(each => [each.id, each.turn]), [["asks", true], ["runs", false], ["could", false], ["draft", false], ["over", false]]);
  });
  it("names the dates that are still ahead", () => {
    assert.deepEqual(ahead(row({ tasks: [own("sponsor-review")], line: line() }), now).map(each => each.says), ["decision", "objections end"]);
    assert.deepEqual(ahead(row({ tasks: [own("paid")], line: line() }), now), []);
  });
});

describe("what waits for somebody", () => {
  const ACTIONS = ["commit", "fund", "replace-reviewer", "abandon", "choose-participant", "judge", "choose-winner", "answer-challenges", "pay-now", "sign-payment", "submit", "resubmit", "retry-check", "challenge", "accept-appointment", "rule", "finalize", "sign-settlement", "send-transaction"];
  it("has words and a place for every action of the server", () => {
    for (const action of ACTIONS) for (const due of [at(2), null]) {
      const wait = item(action, { due }), each = row({ tasks: [own("sponsor-review")], items: [wait], line: line({ review: review([entry("s1", "passed", "pending-human-review")]) }) }), asked = askedOf(each, wait, now);
      assert.match(hrefOf(wait), /^\/agreements\/a\/(terms|work|checks|decision|objections|payout)$/);
      // Nobody waits for the last three, so they never stand at the head of the workspace.
      for (const text of [...(["abandon", "pay-now", "challenge"].includes(action) ? [] : [asked.first]), asked.then, asked.text]) { assert.match(text, /\S\.$/, action); if (due) assert.doesNotMatch(text, /undefined|null|NaN/, `${action}: ${text}`); }
      assert.ok(asked.verb && !/undefined/.test(asked.verb), action);
    }
  });
  it("says what silence means as the agreement sets it", () => {
    const candidates = [entry("s1", "passed", "pending-human-review"), entry("s2", "passed", "pending-human-review")], text = (silence: AgreementLine["rules"]["silence"], lapses = true, action = "judge") => { const wait = item(action), each = row({ tasks: [own("sponsor-review")], items: [wait], line: line({ rules: { silence, lapses }, review: review(candidates) }) }); return askedOf(each, wait, now).text; };
    assert.match(text("accepted"), /counts as good/);
    assert.match(text("open"), /stays open/);
    assert.match(text("reviewer"), /independent reviewer does/);
    assert.match(text("reviewer", true, "rule"), /the result stands as it is/);
    assert.match(text("reviewer", false, "rule"), /waits for your ruling/);
  });
  it("only speaks of comparing when there is something to compare", () => {
    assert.equal(verbOf(item("judge"), line({ review: review([entry("s1", "passed", "pending-human-review")]) })), "Look at the design");
    assert.deepEqual([verbOf(item("resubmit")), verbOf(item("resubmit"), null, true)], ["See what failed", "See what to change"], "a request of the sponsor is not a failed check");
    assert.equal(verbOf({ ...item("send-transaction"), label: "Take the reward back" }), "Take the reward back", "the row names the transaction as the head of the page does");
    assert.equal(verbOf(item("judge"), line({ review: review([entry("s1", "passed", "pending-human-review"), entry("s2", "passed", "pending-human-review")]) })), "Compare the designs");
  });
});
