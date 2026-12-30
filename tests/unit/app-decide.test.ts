import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { contestedOf, headlineOf, historyOf, leaderOf, tracesOf, whereabouts, whoIs, whom, writtenOf } from "../../lib/app-data/decide";
import { mayJudge } from "../../lib/app-data/judge";
import type { CandidateView, DisputeRecord, ReviewView } from "../../lib/app-data/types";

const A = "aaaaaaaa-0000-4000-8000-000000000000", B = "bbbbbbbb-0000-4000-8000-000000000000", X = "cccccccc-0000-4000-8000-000000000000", D = "dddddddd-0000-4000-8000-000000000000";
const work = (id: string, day: number, status = "passed", eligibility: CandidateView["eligibility"] = "eligible"): CandidateView => ({ id, at: `2026-01-0${day}T00:00:00Z`, eligibility, outcomes: [{ criterion: "clear", status: status as "passed", source: "sponsor" }] });
const NONE = { assess: false, nominate: false, finalize: false, assessIndependently: false, rule: false, counter: false, challenge: false, sign: false, correct: false, release: false, requestChanges: false };
const review = (rest: Partial<ReviewView> = {}) => ({
  role: "sponsor", stage: "sponsor-review", candidates: [work(A, 1), work(B, 2)], ownSubmission: null, revisions: {}, resolution: null, nomination: null, provisional: null, leading: null, choosing: false, actions: NONE, disputes: [], policies: null, reviewed: true,
  current: { winner: null, status: "pending", candidates: [] }, criteria: [{ id: "clear", description: "Easy to read", deliverable: "page.md", method: "sponsor-review@1" }, { id: "words", description: "300 words", deliverable: "page.md", method: "document-structure@1" }],
  selection: { method: "sponsor-choice", rules: "The clearest one." }, schedule: [["submission", 3], ["sponsor-review", 5], ["challenge", 7], ["primary", 9]].map(([stage, day]) => ({ stage, endsAt: `2026-01-0${day}T07:00:00Z` })), ...rest,
}) as unknown as ReviewView;
const terms = { deliverables: [{ name: "page.md", format: "markdown" }], policies: null };
const says = (rest: Partial<ReviewView>, reason?: string) => headlineOf(review(rest), terms, reason);

describe("who somebody is", () => {
  it("numbers people by when they started, and never names whoever the viewer cannot see", () => {
    assert.deepEqual([whoIs(review(), B), whom(review(), B), whoIs(review(), X), whom(review(), X)], ["Participant 2", "Participant 2", "Another participant", "another participant"]);
    const mine = review({ ownSubmission: A, candidates: [work(A, 1)], revisions: { [A]: [{ id: X }, { id: A }] as never } });
    assert.deepEqual([whoIs(mine, A), whoIs(mine, X), whom(mine, A), whoIs(mine, B)], ["You", "You", "you", "Another participant"]);
  });
});

describe("what the page about the decision says first", () => {
  it("asks the sponsor to choose, and says what was chosen", () => {
    assert.deepEqual(says({}), { title: "Which page wins?", text: "The clearest one." });
    assert.equal(says({ candidates: [work(A, 1)] }).title, "Does this page win?");
    const chosen = { nomination: { id: B, reason: "It is the clearest one.", superseded: false, supersededBy: null } };
    assert.deepEqual(says(chosen), { title: "You chose Participant 2.", text: "", said: "It is the clearest one." });
    assert.equal(says({ ...chosen, role: "reviewer" }).title, "The sponsor chose Participant 2.");
    assert.equal(leaderOf(review(chosen)), B);
  });
  it("never lets a choice stand that no longer counts", () => {
    const gone = (supersededBy: string, rest: Partial<ReviewView> = {}) => says({ stage: "primary", choosing: true, nomination: { id: B, reason: "It is the clearest one.", superseded: true, supersededBy }, ...rest });
    assert.match(gone("selection challenge 1").text, /^A reviewer agreed with an objection to it\. A reviewer chooses now\./);
    assert.match(gone("the nominee is no longer eligible").text, /^That page no longer meets every requirement\./);
    assert.match(gone("the nominee's verification was declared unrecoverable").text, /no correct result/);
    const own = gone("selection challenge 1", { role: "reviewer", actions: { ...NONE, finalize: true } });
    assert.deepEqual([own.title, own.said], ["Now you choose the winner.", undefined]);
    assert.equal(leaderOf(review({ nomination: { id: B, reason: "", superseded: true, supersededBy: "" } })), null);
  });
  it("tells a reviewer when the choice is theirs", () => {
    assert.deepEqual(says({ role: "reviewer", stage: "primary", choosing: true, actions: { ...NONE, finalize: true } }), { title: "You choose the winner.", text: "The sponsor did not choose in time. The clearest one." });
    assert.equal(says({ stage: "primary", choosing: true }).title, "A reviewer chooses the winner now.");
    assert.equal(says({ role: "reviewer" }).title, "The sponsor compares two pages.");
  });
  it("speaks of the requirements where the rules choose the winner", () => {
    const open = [work(A, 1, "pending-human-review", "pending"), work(B, 2, "pending-human-review", "pending")], rule = { method: "first-valid" as const };
    assert.deepEqual(says({ selection: rule, candidates: open }), { title: "Which pages meet every requirement?", text: "The first delivery that meets every requirement wins." });
    assert.equal(says({ selection: rule, candidates: open.slice(0, 1) }).title, "Does this page meet every requirement?");
    assert.equal(says({ selection: rule, candidates: open, stage: "challenge" }).title, "A reviewer decides now.");
    assert.equal(says({ selection: rule, candidates: open, stage: "challenge", role: "reviewer", actions: { ...NONE, assessIndependently: true } }).title, "Now you decide.");
    assert.equal(says({ selection: rule, stage: "challenge", current: { winner: A, status: "winner", candidates: [] } }).title, "Participant 1 was the first to meet every requirement.");
    assert.equal(says({ selection: rule, candidates: [work(A, 1, "failed", "ineligible")], current: { winner: null, status: "no-eligible", candidates: [] } }).title, "Nobody meets every requirement.");
  });
  it("tells a participant only what a participant may know", () => {
    const mine = { role: "participant" as const, ownSubmission: A, candidates: [work(A, 1)] };
    assert.match(says(mine).title, /^The sponsor chooses by .*5 January/);
    assert.equal(says({ ...mine, stage: "challenge", current: { winner: A, status: "winner", candidates: [] } }).title, "Your page is ahead.");
    // Once nobody can object any more, the page does not offer it.
    assert.match(says({ ...mine, stage: "challenge", current: { winner: B, status: "winner", candidates: [] } }).text, /You can object until .*7 January/);
    assert.equal(says({ ...mine, stage: "primary", current: { winner: B, status: "winner", candidates: [] } }).text, "The clearest one.");
    assert.equal(says({ ...mine, stage: "challenge", current: { winner: B, status: "winner", candidates: [] } }).title, "Another page is ahead.");
    const final = (winner: string | null, status = "winner") => says({ ...mine, stage: "primary", current: null, resolution: { winner, status, candidates: [] } }).title;
    assert.deepEqual([final(A), final(B), final(null, "no-eligible"), final(null, "pending")], ["You won.", "Another participant won.", "Nobody wins.", "There is no result."]);
  });
});

describe("what was decided", () => {
  const dispute = (rest: Partial<DisputeRecord>) => ({ id: D, kind: "rejection", submissionId: A, criterion: "clear", targetSubmissionId: null, targetCriterion: null, reason: "It is clear.", at: "", counterargument: null, outcome: null, ruling: null, ruledAt: null, ...rest }) as DisputeRecord;
  it("says what somebody objects to", () => {
    assert.deepEqual(contestedOf(review(), dispute({})), { who: "Participant 1", submissionId: A, criterion: "clear", text: "Easy to read", result: "failed", automatic: false });
    assert.equal(contestedOf(review(), dispute({ criterion: "words" })).automatic, true);
    assert.deepEqual(contestedOf(review(), dispute({ kind: "eligibility", criterion: null, targetSubmissionId: B, targetCriterion: "clear" })).who, "Participant 2");
    assert.equal(contestedOf(review({ nomination: { id: B, reason: "", superseded: false, supersededBy: null } }), dispute({ kind: "selection", criterion: null })).who, "Participant 2");
    // A participant never learns who the other one is.
    assert.equal(contestedOf(review({ role: "participant", ownSubmission: A, candidates: [work(A, 1)], leading: { submissionId: B, chosen: null, decisions: [] } }), dispute({ kind: "selection", criterion: null })).who, "Another participant");
  });
  it("tells every decision in its order, with the words of whoever decided", () => {
    const decisions = [["sponsor-assessment", `${A}/clear`, "failed", "Too many long words."], ["nomination", B, null, "The clearest."], ["challenge", D, null, "It is clear."], ["ruling", D, "upheld", "The sentences are short."], ["verification-correction", `${B}:1`, "re-execute/adapter-defect", "It counts headings twice."], ["resolution", "hash", "pay", null]]
      .map(([kind, subject, outcome, reason]) => ({ kind, subject, outcome, reason, at: "", actorId: null })) as NonNullable<ReviewView["audit"]>["decisions"];
    const found = historyOf(review({ disputes: [dispute({})], audit: { decisions }, resolution: { winner: A, status: "winner", candidates: [] } }));
    assert.deepEqual(found.map(item => [item.title, item.text]), [["You judged Participant 1", "“Easy to read”: does not meet it"], ["You chose Participant 2", ""], ["Participant 1 objected", "Participant 1: “Easy to read”"], ["A reviewer agreed with the objection", "Participant 1: “Easy to read”"],
      ["A reviewer set a result aside", "Participant 2: checked again: the check itself works wrongly."], ["The outcome became final", "The reward goes to Participant 1."]]);
    assert.deepEqual(writtenOf({ audit: { decisions } }, A), [{ criterion: "clear", by: "sponsor", outcome: "failed", text: "Too many long words." }]);
    assert.deepEqual(writtenOf({ audit: { decisions } }, B), []);
    const alone = historyOf(review({ reviewed: false, disputes: [dispute({ criterion: "words" })], audit: { decisions: decisions.slice(3, 5).map(item => ({ ...item, outcome: item.kind === "ruling" ? "upheld" : "re-execute/contested-result" })) } }));
    assert.deepEqual(alone.map(item => item.title), ["The check runs once more", "The first result was set aside"]);
  });
  it("lets a reviewer decide what counts only because the sponsor said nothing", () => {
    const silent = { criterion: "clear", status: "passed" as const, source: "silence" as const };
    assert.equal(mayJudge({ actions: { ...NONE, assessIndependently: true } }, silent), true);
    assert.equal(mayJudge({ actions: { ...NONE, assess: true } }, silent), false);
    assert.equal(mayJudge({ actions: { ...NONE, assessIndependently: true } }, { ...silent, source: "sponsor" }), false);
  });
});

describe("where the numbers of an argument stand", () => {
  it("finds them in every text and explains what follows from the table", () => {
    const found = tracesOf(["The station needs 45, not 51.", "120 are there and 171 came, so 51 are missing.", "We recommend 45 stands.", "Station 120 171"], [[["Station", "120", "171"]]]);
    assert.deepEqual(found.map(item => [item.number, item.in, item.from]), [["51", [1, 1, 0, 0], "171 − 120, Station"], ["45", [1, 0, 1, 0], null], ["120", [0, 1, 0, 1], null], ["171", [0, 1, 0, 1], null]]);
  });
  it("claims nothing where nothing follows, and stays small for long texts", () => {
    assert.deepEqual(tracesOf(["about 7 people", "none"], [[["Station", "120", "", "x"]]]), [{ number: "7", in: [1, 0], from: null }]);
    assert.equal(tracesOf([Array.from({ length: 300 }, (_, index) => index).join(" "), ""]).length, 40);
  });

  it("gives a file that cannot be read no column, because an empty one would say that the number is not in it", () => {
    const report = { name: "report.md", text: "We recommend 45 stands.", kind: "document" as const, rows: [], given: false }, counts = { name: "counts.csv", text: "place,stands,bicycles\nStation,120,171\n", kind: "table" as const, rows: [["Station", "120", "171"]], given: true };
    const whole = whereabouts(["45 is wrong", "51 are missing"], [report, counts], "Name a source for every number.");
    assert.deepEqual([whole.names, whole.traces], [["report.md", "counts.csv"], [{ number: "45", in: [1, 0, 1, 0, 0], from: null }, { number: "51", in: [0, 1, 0, 0, 0], from: "171 − 120, Station" }]]);
    const part = whereabouts(["45 is wrong", "51 are missing"], [null, counts], "Name a source for every number.");
    assert.deepEqual([part.names, part.traces.map(item => item.in)], [["counts.csv"], [[1, 0, 0, 0], [0, 1, 0, 0]]]);
  });

  it("finds every number of a table and of JSON, where a comma stands between two values and not in a number", () => {
    const seen = (kind: "table" | "json" | "document" | null, text: string, numbers: string) => whereabouts([numbers, ""], [{ name: "file", text, kind, rows: [], given: true }], "").traces.map(item => item.in[2]);
    assert.deepEqual(seen("table", "place,stands,bicycles\nLibrary,40,66\nHall,60,58\n", "40 66 60 58 4066"), [1, 1, 1, 1, 0]);
    // With semicolons a comma belongs to the number, and so it does in quotation marks.
    assert.deepEqual(seen("table", "place;share\r\nLibrary;40,5\r\n", "40,5 40"), [1, 0]);
    assert.deepEqual(seen("table", "place,people,note\nLibrary,\"1,234\",\"5 \"\"new\"\", 6\"\n7,8,\n", "1,234 5 6 7 8"), [1, 1, 1, 1, 1]);
    assert.deepEqual(seen("table", "place\tstands\nLibrary\t40\n", "40"), [1]);
    assert.deepEqual(seen("json", '{"stands":[40,66,7.5],"note":"1,234 of \\"them\\", 9"}', "40 66 7.5 1,234 9"), [1, 1, 1, 1, 1]);
    assert.deepEqual(seen("document", "It costs 40,66 in all.", "40,66 40"), [1, 0]);
    assert.deepEqual(seen(null, "40,66", "40,66"), [1]);
  });
});
