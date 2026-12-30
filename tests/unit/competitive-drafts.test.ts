import { describe, expect, it } from "vitest";
import { completeDraft, draftInput } from "../../lib/competitive/validation";

const words = { id: "length", description: "Neither too long nor too short.", deliverable: "report.md", method: "document-structure@1" };
const kept = (criterion: object) => draftInput({ criteria: [criterion] }).criteria![0];

describe("the settings of a check in a draft", () => {
  it("have to be usable, as before", () => {
    expect(kept({ ...words, config: { minWords: 10 } })).toEqual({ ...words, config: { minWords: 10 } });
    for (const config of [undefined, {}, { minWords: 9, maxWords: 3 }, { most: 3 }]) expect(() => kept({ ...words, config })).toThrow(/^Criterion length \(document-structure@1\): /);
    expect(() => kept({ ...words, config: {}, unfinished: "" })).toThrow(/Configure required headings or word bounds/);
  });

  it("stay as they are while somebody writes them, with what is wrong", () => {
    expect(kept({ ...words, unfinished: "yes" })).toEqual({ ...words, unfinished: "Provide a document configuration object." });
    expect(kept({ ...words, config: "{ minWords:", unfinished: "yes" })).toMatchObject({ config: "{ minWords:", unfinished: "Provide a document configuration object." });
    expect(kept({ ...words, config: { minWords: 9, maxWords: 3 }, unfinished: "yes" })).toEqual({ ...words, config: { minWords: 9, maxWords: 3 }, unfinished: "minWords cannot exceed maxWords." });
    // What the server stored can come back unchanged, and a mark that is no longer true goes away.
    const again = kept({ ...words, config: { most: 3 }, unfinished: "yes" });
    expect(kept(again)).toEqual(again);
    expect(kept({ ...words, config: { minWords: 10 }, unfinished: "yes" })).toEqual({ ...words, config: { minWords: 10 } });
  });

  it("have the same limits while they are written", () => {
    expect(() => kept({ ...words, config: { minWords: "x".repeat(40_000) }, unfinished: "yes" })).toThrow(/40 KB/);
    expect(() => kept({ ...words, config: { requiredHeadings: ["\u0000"] }, unfinished: "yes" })).toThrow(/^Criterion length/);
    expect(() => kept({ ...words, config: {}, unfinished: true })).toThrow(/unfinished must be a text/);
    expect(() => kept({ ...words, config: {}, unfinished: "yes", note: "x" })).toThrow();
    expect(() => kept({ ...words, method: "guess@1", config: {}, unfinished: "yes" })).toThrow(/criterion method/);
  });

  it("do not become terms before they are done", () => {
    const terms = { title: "Report", objective: "Write it.", scope: "One page.", capacity: 1, submissionDeadline: new Date(Date.now() + 3_600_000).toISOString(), reviewHours: 1, challengeHours: 1, rewardAtomic: "1",
      primaryReviewerId: "first", backupReviewerId: "second", deliverables: [{ name: "report.md", format: "markdown" }], selection: { method: "first-valid" } };
    const fix = (criterion: object) => completeDraft(draftInput({ ...terms, criteria: [criterion] }));
    expect(() => fix({ ...words, config: {}, unfinished: "yes" })).toThrow("Criterion length (document-structure@1): Configure required headings or word bounds.");
    expect(fix({ ...words, config: { minWords: 10 }, unfinished: "yes" }).criteria).toEqual([{ ...words, config: { minWords: 10 } }]);
  });
});
