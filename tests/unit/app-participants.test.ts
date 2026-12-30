import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { byParticipant, contestable, participantName } from "../../lib/app-data/participants";
import type { DiscoveryCriterion } from "../../lib/app-data/types";

describe("participantName", () => {
  it("numbers participants by their first submission, whatever they send afterwards", () => {
    const at = (hour: number) => `2026-12-25T0${hour}:00:00.000Z`;
    const review = { candidates: [{ id: "late", at: at(2) }, { id: "again", at: at(3) }], ownSubmission: null as string | null,
      revisions: { again: [{ id: "first", createdAt: at(1) }, { id: "again", createdAt: at(3) }] } } as unknown as Parameters<typeof participantName>[0];
    assert.deepEqual(byParticipant(review).map(item => item.id), ["again", "late"]);
    assert.deepEqual(["again", "first", "late"].map(id => participantName(review, id)), ["Participant 1", "Participant 1", "Participant 2"]);
    assert.equal(participantName({ ...review, ownSubmission: "late" }, "late"), "Your submission");
    assert.equal(participantName(review, "01234567-89ab"), "Submission 01234567");
  });
});

describe("contestable", () => {
  const criteria = [{ id: "shape", method: "json-schema@1", description: "Has the form." }, { id: "clear", method: "sponsor-review@1", description: "Is clear." }] as DiscoveryCriterion[];
  const outcomes = (shape: string, clear: string) => [{ criterion: "shape", status: shape }, { criterion: "clear", status: clear }];
  const view = (over: object) => ({ ownSubmission: "me", criteria, reviewed: true, disputes: [], corrections: [], selection: { method: "sponsor-choice" }, current: { winner: "other" },
    candidates: [{ id: "me", outcomes: outcomes("passed", "failed") }], ...over }) as unknown as Parameters<typeof contestable>[0];
  const keys = (over: object = {}) => contestable(view(over)).map(item => item.key);

  it("offers what the server accepts: own results that did not pass, and what a person decided for the leader", () => {
    assert.deepEqual(contestable(view({})).map(({ text, criterion, target }) => ({ text, criterion, target })), [
      { text: "Not met: Is clear.", criterion: "clear", target: undefined },
      { text: "Chosen as the winner", criterion: undefined, target: undefined },
      { text: "Met: Is clear.", criterion: undefined, target: { submissionId: "other", criterion: "clear" } }]);
    // The winner of a measured or timed competition follows from the results, so nobody can contest the choice itself.
    assert.deepEqual(keys({ selection: { method: "first-valid" } }), ["own/clear", "leader/clear"]);
    assert.deepEqual(keys({ current: { winner: "me" }, candidates: [{ id: "me", outcomes: outcomes("passed", "passed") }] }), []);
    assert.deepEqual(keys({ current: { winner: null }, candidates: [{ id: "me", outcomes: outcomes("unresolved", "passed") }] }), ["own/shape"]);
    assert.deepEqual(keys({ ownSubmission: null }), []);
  });

  it("leaves out what is contested already, and without reviewers everything but one repetition of an automatic check", () => {
    assert.deepEqual(keys({ disputes: [{ kind: "rejection", criterion: "clear" }, { kind: "selection" }] }), ["leader/clear"]);
    assert.deepEqual(keys({ disputes: [{ kind: "eligibility", targetCriterion: "clear" }] }), ["own/clear", "choice"]);
    const alone = { reviewed: false, candidates: [{ id: "me", outcomes: outcomes("failed", "failed") }] };
    assert.deepEqual(keys(alone), ["own/shape"]);
    assert.deepEqual(keys({ ...alone, corrections: [{ basis: "contested-result" }] }), []);
  });
});
