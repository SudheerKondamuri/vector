import { strict as assert } from "node:assert";
import { describe, it } from "vitest";
import { changedFiles, differences, originalOf, sideOf } from "../../lib/app-data/differences";
import { correctionText, judgedOf, mayAskAgain, mayJudge, proofOf, standingAgain, standingOf, unfinished } from "../../lib/app-data/judge";
import type { CandidateView, DisputeRecord, ReviewView, SubmissionEvidenceView } from "../../lib/app-data/types";
import type { ChangeView } from "../../lib/app-data/work";

const criteria = [{ id: "words", description: "300 words", deliverable: "page", method: "document-structure@1" }, { id: "clear", description: "Easy to read", deliverable: "page", method: "sponsor-review@1" }] as ReviewView["criteria"];
const candidate = (words: string, clear: string, rest: Partial<CandidateView> = {}): CandidateView => ({ id: "s2", at: "2026-01-02T00:00:00Z", eligibility: "pending", outcomes: [{ criterion: "words", status: words as "passed", source: "automated" }, { criterion: "clear", status: clear as "passed", source: null }], ...rest });
const delivery = (rest: Partial<SubmissionEvidenceView> = {}) => ({ submission: { id: "s2" }, assessments: [], reviewerAssessments: [], receipts: [], verification: { currentEvidence: null }, ...rest }) as unknown as SubmissionEvidenceView;
const dispute = (rest: Partial<DisputeRecord>): DisputeRecord => ({ id: "d", kind: "rejection", submissionId: "s2", criterion: "words", targetSubmissionId: null, targetCriterion: null, reason: "", at: "", counterargument: null, outcome: null, ruling: null, ruledAt: null, ...rest });
const stands = (words: string, clear: string, disputes: DisputeRecord[] = [], submission = delivery()) => standingOf(judgedOf({ criteria, disputes }, candidate(words, clear), submission), "The page of Participant 1", "sponsor");

describe("how one delivery stands", () => {
  it("says it in one sentence, whatever its results are", () => {
    assert.equal(stands("passed", "passed").title, "The page of Participant 1 meets every requirement");
    assert.equal(stands("passed", "pending-human-review").title, "The page of Participant 1 passes the automatic checks");
    assert.equal(stands("passed", "pending-human-review").text, "One requirement needs a person.");
    assert.deepEqual([stands("failed", "pending-human-review").title, stands("failed", "pending-human-review").text], ["The page of Participant 1 fails one requirement", "One other requirement needs a person."]);
    assert.equal(stands("failed", "failed").title, "The page of Participant 1 fails two requirements");
    assert.equal(stands("not-evaluated", "pending-human-review").kind, "running");
    assert.equal(stands("re-executing", "pending-human-review").title, "The page of Participant 1 is being checked again");
  });
  it("never blames the work for a technical problem", () => {
    for (const status of ["execution-error", "unresolved"]) { const found = stands(status, "failed"); assert.equal(found.kind, "stopped"); assert.match(found.text, /not a fault of the work/); }
  });
  it("names who rejects it", () => {
    const said = [{ criterion: "clear", outcome: "failed" as const, reason: "Too many long words." }];
    assert.equal(stands("passed", "failed", [], delivery({ assessments: said })).title, "You reject the page of Participant 1");
    assert.equal(standingOf(judgedOf({ criteria, disputes: [] }, candidate("passed", "failed"), delivery({ assessments: said })), "Your page", "participant").title, "The sponsor rejects your page");
    assert.equal(standingOf(judgedOf({ criteria, disputes: [] }, candidate("passed", "failed"), delivery({ reviewerAssessments: said })), "Your page", "participant").title, "A reviewer rejects your page");
  });
  it("marks a result as contested only while somebody objects to it", () => {
    assert.deepEqual(judgedOf({ criteria, disputes: [dispute({})] }, candidate("failed", "passed"), null).map(item => item.status), ["contested", "passed"]);
    assert.match(stands("failed", "passed", [dispute({})]).text, /There is an objection to one result\.$/);
    for (const over of [{ outcome: "dismissed" as const }, { lapsed: true }, { submissionId: "other" }]) assert.equal(judgedOf({ criteria, disputes: [dispute(over)] }, candidate("failed", "passed"), null)[0].status, "failed");
    const about = dispute({ kind: "eligibility", submissionId: "other", criterion: null, targetSubmissionId: "s2", targetCriterion: "clear" });
    assert.equal(judgedOf({ criteria, disputes: [about] }, candidate("passed", "passed"), null)[1].status, "contested");
  });
  it("shows an earlier version as it was recorded, not as the latest one counts", () => {
    const earlier = delivery({ assessments: [{ criterion: "clear", outcome: "failed", reason: "Hard to read." }], receipts: [{ status: "evaluated", attempt: 1, evidenceHash: "e", results: [{ criterion: "words", status: "failed" }, { criterion: "clear", status: "pending-human-review" }] }] });
    assert.deepEqual(judgedOf({ criteria, disputes: [dispute({})] }, candidate("passed", "passed"), earlier, false).map(item => item.status), ["failed", "failed"]);
  });
  it("says when silence counted as accepted", () => {
    const quiet = candidate("passed", "passed"); quiet.outcomes[1].source = "silence";
    assert.equal(judgedOf({ criteria, disputes: [] }, quiet, delivery())[1].said[0].by, "silence");
  });
});

describe("what somebody may do with a delivery", () => {
  const actions = (rest: Partial<ReviewView["actions"]>) => ({ actions: { requestChanges: false, assess: false, nominate: false, counter: false, challenge: false, rule: false, assessIndependently: false, finalize: false, sign: false, correct: false, release: false, ...rest } });
  it("lets the sponsor judge until it goes to a reviewer, and the reviewer from then on", () => {
    const waits = { criterion: "clear", status: "pending-human-review" as const };
    assert.equal(mayJudge(actions({ assess: true }), waits), true);
    assert.equal(mayJudge(actions({ assess: true }), { ...waits, escalated: true }), false);
    assert.equal(mayJudge(actions({ assessIndependently: true }), { ...waits, escalated: true }), true);
    assert.equal(mayJudge(actions({}), waits), false);
    assert.equal(mayJudge(actions({ assess: true }), { criterion: "clear", status: "passed" }), false);
    assert.equal(mayJudge(actions({ assess: true }), undefined), false);
  });
  it("asks once for each version, and never for work that has won by coming first", () => {
    const at = (revision: number, asked = false) => ({ s2: [{ id: "s2", revision, createdAt: "", changeRequest: asked ? { message: "", criteria: [], createdAt: "" } : null }] }) as unknown as ReviewView["revisions"], base = { ...actions({ requestChanges: true }), selection: { method: "sponsor-choice" as const }, maxRevisions: 3 };
    assert.equal(mayAskAgain({ ...base, revisions: at(1) }, candidate("failed", "passed")), true);
    assert.equal(mayAskAgain({ ...base, revisions: at(3) }, candidate("failed", "passed")), false);
    assert.equal(mayAskAgain({ ...base, revisions: at(1, true) }, candidate("failed", "passed")), false);
    assert.equal(mayAskAgain({ ...base, revisions: {} }, candidate("failed", "passed")), false);
    assert.equal(mayAskAgain({ ...base, selection: { method: "first-valid" }, revisions: at(1) }, candidate("passed", "passed", { eligibility: "eligible" })), false);
    assert.equal(mayAskAgain({ ...base, ...actions({}), revisions: at(1) }, candidate("failed", "passed")), false);
  });
  it("offers another run only while the server has one left", () => {
    const run = (rest: object) => ({ status: "unresolved", retriesRemaining: 1, ...rest }) as NonNullable<SubmissionEvidenceView["verification"]>, here = { replaced: false, reviewed: true };
    assert.deepEqual(unfinished(run({}), here), { again: true, text: "The checks can run again on the same files, one more time." });
    assert.equal(unfinished(run({ retriesRemaining: 0 }), here).again, false);
    assert.match(unfinished(run({ retriesRemaining: 0 }), here).text, /A reviewer can/);
    assert.doesNotMatch(unfinished(run({ retriesRemaining: 0 }), { replaced: false, reviewed: false }).text, /reviewer/);
    assert.equal(unfinished(run({}), { replaced: true, reviewed: true }).again, false);
    assert.equal(unfinished(run({ unrecoverable: true }), here).again, false);
    assert.equal(unfinished(run({ status: "queued" }), here).text, "The checks start again by themselves.");
  });
});

describe("where a result comes from", () => {
  it("names every step with its fingerprint", () => {
    const steps = proofOf({ status: "evaluated", attempt: 1, evidenceHash: "eee", bundleHash: "bbb", evaluator: { id: "vector-evaluators", version: "1.4.0", digest: "ddd" }, environment: { runtime: "v26.8.1", isolation: "container" }, hiddenMaterials: [{ name: "stops.json" }], results: [] });
    assert.deepEqual(steps.map(step => step.print), ["bbb", "ddd", undefined, "eee"]);
    assert.equal(steps[2].title, "A sealed sandbox");
    assert.equal(steps[3].text, "stops.json stays hidden from participants");
  });
  it("does not claim more for old or plain records than they say", () => {
    const steps = proofOf({ status: "evaluated", attempt: 1, evidenceHash: "eee", results: [] });
    assert.equal(steps[1].print, undefined);
    assert.equal(steps[2].title, "A separate process");
    assert.equal(proofOf({ status: "evaluated", attempt: 1, evidenceHash: "e", environment: { isolation: "microvm" }, results: [] })[2].title, "A virtual machine of its own");
  });
  it("explains a correction", () => {
    assert.equal(correctionText({ disposition: "re-execute", basis: "adapter-defect" }), "Checked again: the check itself works wrongly.");
    assert.equal(correctionText({ disposition: "unrecoverable", basis: "contested-result" }), "Left without a result: somebody objected to the result.");
  });
});

describe("two results of the same project", () => {
  const fact = (sha256: string, mode = "644") => ({ mode, sizeBytes: 4, sha256 }) as ChangeView["files"][number]["before"];
  const view = (files: ChangeView["files"]): ChangeView => ({ repositoryId: "r", baseTree: "", resultTree: "", added: 0, modified: 0, deleted: [], fileCount: 0, files });
  const mine = view([{ path: "a.js", change: "modified", before: fact("a0"), after: fact("a1") }, { path: "new.js", change: "added", before: null, after: fact("n1") }, { path: "same.js", change: "modified", before: fact("s0"), after: fact("s1") }]);
  const theirs = view([{ path: "b.js", change: "deleted", before: fact("b0"), after: null }, { path: "same.js", change: "modified", before: fact("s0"), after: fact("s1") }]);
  it("lists only what is different between them", () => {
    assert.deepEqual(differences(theirs, mine).map(({ path, change }) => [path, change]), [["a.js", "modified"], ["b.js", "added"], ["new.js", "added"]]);
    assert.deepEqual(differences(mine, theirs).map(({ path, change }) => [path, change]), [["a.js", "modified"], ["b.js", "deleted"], ["new.js", "deleted"]]);
    assert.deepEqual(differences(mine, mine), []);
    assert.deepEqual(changedFiles(theirs).map(({ path, sizeBytes }) => [path, sizeBytes]), [["b.js", 4], ["same.js", 4]]);
  });
  it("reads a file where its content really is", () => {
    assert.match(sideOf("task", "sub", "changes", mine, "a.js", fact("a0"))!.url, /submissions\/sub\/artifacts\/changes\?path=a\.js$/);
    // Untouched there, so it is the original.
    assert.match(sideOf("task", "sub", "changes", theirs, "a.js", fact("a0"))!.url, /materials\/task\/r\?path=a\.js$/);
    assert.equal(sideOf("task", "sub", "changes", theirs, "b.js", fact("b0")), null);
    assert.equal(originalOf("task", mine, "new.js", null), null);
  });
});

it("a check that runs once more says so, whether a reviewer or the participant started it", () => {
  const again = standingAgain("Your page");
  assert.deepEqual([again.kind, again.title], ["running", "Your page is being checked again"]);
  assert.deepEqual(standingOf(judgedOf({ criteria, disputes: [] }, candidate("passed", "re-executing"), delivery()), "Your page", "participant"), again);
});
