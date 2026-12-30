import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { courseOf } from "../../lib/app-data/course";
import { notesOf, openText } from "../../lib/app-data/notes";
import type { ReviewView, TaskDetail } from "../../lib/app-data/types";
import type { Phase } from "../../lib/competitive/lifecycle";

const at = (day: number) => new Date(2027, 0, day, 12, 0).toISOString();
const schedule = [["submission", 4], ["sponsor-review", 6], ["challenge", 8], ["primary", 9], ["backup", 10]].map(([stage, end]) => ({ stage, endsAt: at(end as number) }));
const terms = (more: object = {}) => ({ deliverables: [{ name: "page.md", format: "markdown" }], capacity: 3, availableSlots: 3, mode: "judgment", selection: { method: "sponsor-choice" }, schedule, submissionDeadline: at(4), policies: null,
  criteria: [{ id: "words", method: "document-structure@1", description: "Long enough.", deliverable: "page.md" }, { id: "clear", method: "sponsor-review@1", description: "Clear.", deliverable: "page.md" }], ...more }) as never;
const A = "11111111-1111-4111-8111-111111111111";
const review = (stage: string, words = "passed", clear = "pending-human-review", more: object = {}) => ({ stage, schedule, ownSubmission: null, criteria: [{ id: "words", method: "document-structure@1" }, { id: "clear", method: "sponsor-review@1" }], revisions: {}, nomination: null, current: null, resolution: null, disputes: [], choosing: false,
  candidates: [{ id: A, at: at(2), eligibility: "pending", outcomes: [{ criterion: "words", status: words }, { criterion: "clear", status: clear }] }], ...more }) as unknown as ReviewView;
const notes = (phase: Phase, given: ReviewView | null = null, more: object = {}, task: object = {}) => notesOf({ task: terms(task), phase, course: courseOf({ terms: terms(task), review: given, phase }), review: given, ...more });

describe("what stands under each stage", () => {
  it("says until when a stage is open, and how a finished one ended", () => {
    assert.deepEqual(notes("open", review("submission")).slice(0, 4), ["cannot change", "until 4 Jan", "1 of 1 pass", "by 6 Jan"]);
    assert.deepEqual(notes("sponsor-review", review("sponsor-review")).slice(0, 4), ["cannot change", "1 delivered", "1 of 1 pass", "by 6 Jan"]);
    assert.equal(notes("sponsor-review", review("sponsor-review", "not-evaluated"))[2], "checking now");
    assert.equal(notes("sponsor-review", review("sponsor-review", "execution-error"))[2], "not finished", "a check that stopped is not running");
    assert.equal(notes("sponsor-review", review("sponsor-review", "passed", "passed", { nomination: { id: A, superseded: false } }))[3], "made");
    assert.deepEqual(notes("paid", review("backup", "passed", "passed")).slice(3), ["made", "over", "paid"]);
    assert.equal(notes("refunded", { ...review("backup"), candidates: [] })[3], "nothing to decide");
  });
  it("claims nothing about deliveries that could not be loaded", () => {
    for (const phase of ["open", "sponsor-review", "challenge", "primary-review"] as Phase[]) assert.deepEqual(notes(phase, null, { unknown: true }), ["cannot change", null, null, null, null, null], phase);
    // What happened to the money is known without them.
    assert.deepEqual((["paid", "refunded", "resolved"] as Phase[]).map(phase => notes(phase, null, { unknown: true })[5]), ["paid", "returned", "ready"]);
  });
  it("counts the viewer's own time where they hold a place", () => { assert.equal(notes("open", null, { until: at(2) })[1], "until 2 Jan"); });
  it("puts an open objection before the payout", () => {
    const contested = notes("challenge", review("challenge", "passed", "failed", { disputes: [{ id: "d", outcome: null, lapsed: false }] }));
    assert.deepEqual(contested.slice(4), ["ruling by 9 Jan", "after the ruling"]);
    assert.equal(notes("resolved", review("primary", "passed", "failed", { disputes: [{ id: "d", outcome: "dismissed", lapsed: false }] }))[4], "ruled");
  });
  it("promises nothing in an agreement that never opened", () => {
    assert.equal(notes("abandoned")[0], "withdrawn");
    assert.equal(notes("funding-lapsed")[0], "never opened");
    for (const phase of ["abandoned", "funding-lapsed"] as Phase[]) assert.deepEqual(notes(phase).slice(5), [null], phase);
  });
  it("names who decides only where people do", () => {
    const automatic = { selection: { method: "first-valid" }, criteria: [{ id: "words", method: "document-structure@1", description: "Long enough.", deliverable: "page.md" }] };
    assert.equal(notes("open", null, {}, automatic)[3], "by the checks");
    assert.equal(notes("open", null, {}, { criteria: [{ id: "clear", method: "sponsor-review@1", description: "Clear.", deliverable: "page.md" }] })[2], "nothing automatic");
  });
});

describe("the sentence for somebody without a part", () => {
  const says = (task: object, phase: Phase = "open") => openText({ task: terms(task), lifecycle: { phase, terminal: ["paid", "refunded"].includes(phase) } } as unknown as TaskDetail, new Date(2027, 0, 1, 12, 0).getTime());
  it("says how one can take part", () => {
    assert.equal(says({ availableSlots: 2 }), "Open until Monday 4 January, and two places are free.");
    assert.equal(says({ availableSlots: 1 }), "Open until Monday 4 January, and one place is free.");
    assert.equal(says({ availableSlots: 0 }), "Every place is taken. Deliveries are possible until Monday 4 January.");
    assert.match(says({ policies: { participation: { mode: "assigned" } } }), /^The sponsor chooses who does it/);
    assert.match(says({ availableSlots: 0, policies: { participation: { mode: "claim" } } }), /^Somebody works on it now/);
    assert.match(says({}, "challenge"), /are being judged/);
    assert.match(says({}, "paid"), /paid to the winner/);
  });
});
