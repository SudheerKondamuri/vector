/**
 * Milestone 1.7: which unresolved entries can change the outcome, for every selection method under both committed
 * rules. `unresolved-blocks@1` must keep the historical results exactly.
 */
import { describe, expect, it } from "vitest";
import { analyzeSelection, selectWinner, type Candidate, type SelectionRule } from "../../lib/competitive/selection";

const at = (minute: number) => `2030-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
const entry = (id: string, minute: number, eligibility: Candidate["eligibility"], metric?: number): Candidate => ({ id, at: at(minute), eligibility, ...(metric === undefined ? {} : { metric }) });
const firstValid = { method: "first-valid" as const };
const best = (direction: "min" | "max" = "max") => ({ method: "best-measured" as const, direction });
const choice = { method: "sponsor-choice" as const };
const both: SelectionRule[] = ["unresolved-blocks@1", "outcome-impact@1"];

describe("first-valid", () => {
  for (const rule of both) {
    it(`${rule}: an earlier unresolved entry blocks; a later one does not`, () => {
      expect(analyzeSelection(firstValid, [entry("a", 1, "pending"), entry("b", 2, "eligible")], undefined, rule)).toEqual({ winner: undefined, blocking: ["a"], reason: "unresolved-could-change-outcome" });
      expect(analyzeSelection(firstValid, [entry("a", 1, "eligible"), entry("b", 2, "pending")], undefined, rule)).toEqual({ winner: "a", blocking: [], reason: "decided" });
      expect(analyzeSelection(firstValid, [entry("a", 1, "ineligible"), entry("b", 2, "pending")], undefined, rule)).toMatchObject({ winner: undefined, blocking: ["b"] });
      expect(analyzeSelection(firstValid, [entry("a", 1, "ineligible")], undefined, rule)).toEqual({ winner: null, blocking: [], reason: "no-eligible" });
    });
  }

  it("breaks equal submission times by submission ID", () => {
    expect(selectWinner(firstValid, [entry("b", 1, "eligible"), entry("a", 1, "eligible")])).toBe("a");
    expect(analyzeSelection(firstValid, [entry("b", 1, "eligible"), entry("a", 1, "pending")])).toMatchObject({ winner: undefined, blocking: ["a"] });
  });
});

describe("best-measured", () => {
  it("unresolved-blocks@1: any unresolved entry blocks, as before", () => {
    expect(analyzeSelection(best(), [entry("a", 1, "eligible", 10), entry("b", 2, "pending", 1)])).toMatchObject({ winner: undefined, blocking: ["b"] });
  });

  it("outcome-impact@1: an unresolved entry whose trustworthy metric cannot beat the leader does not block", () => {
    const rule = "outcome-impact@1";
    expect(analyzeSelection(best(), [entry("a", 1, "eligible", 10), entry("b", 2, "pending", 9)], undefined, rule)).toEqual({ winner: "a", blocking: [], reason: "decided" });
    expect(analyzeSelection(best(), [entry("a", 1, "eligible", 10), entry("b", 2, "pending", 11)], undefined, rule)).toMatchObject({ winner: undefined, blocking: ["b"] });
    expect(analyzeSelection(best("min"), [entry("a", 1, "eligible", 10), entry("b", 2, "pending", 11)], undefined, rule)).toMatchObject({ winner: "a" });
    expect(analyzeSelection(best("min"), [entry("a", 1, "eligible", 10), entry("b", 2, "pending", 9)], undefined, rule)).toMatchObject({ blocking: ["b"] });
  });

  it("outcome-impact@1: applies the committed tie-break to equal metrics", () => {
    const rule = "outcome-impact@1";
    expect(analyzeSelection(best(), [entry("a", 1, "eligible", 10), entry("b", 2, "pending", 10)], undefined, rule)).toMatchObject({ winner: "a", blocking: [] });
    expect(analyzeSelection(best(), [entry("a", 2, "eligible", 10), entry("b", 1, "pending", 10)], undefined, rule)).toMatchObject({ winner: undefined, blocking: ["b"] });
  });

  it("outcome-impact@1: stays conservative without a metric, without an eligible leader, or with an unmeasured eligible entry", () => {
    const rule = "outcome-impact@1";
    expect(analyzeSelection(best(), [entry("a", 1, "eligible", 10), entry("b", 2, "pending")], undefined, rule)).toMatchObject({ winner: undefined, blocking: ["b"] });
    expect(analyzeSelection(best(), [entry("a", 1, "ineligible"), entry("b", 2, "pending", 1)], undefined, rule)).toMatchObject({ winner: undefined, blocking: ["b"] });
    expect(analyzeSelection(best(), [entry("a", 1, "eligible")], undefined, rule)).toEqual({ winner: undefined, blocking: [], reason: "metric-missing" });
    expect(analyzeSelection(best(), [entry("a", 1, "ineligible")], undefined, rule)).toEqual({ winner: null, blocking: [], reason: "no-eligible" });
  });
});

describe("sponsor-choice", () => {
  it("unresolved-blocks@1: any unresolved entry blocks even a valid nomination", () => {
    expect(analyzeSelection(choice, [entry("a", 1, "eligible"), entry("b", 2, "pending")], "a")).toMatchObject({ winner: undefined, blocking: ["b"] });
  });

  it("outcome-impact@1: a conclusively eligible nominee is selected despite other unresolved entries, never an unresolved one", () => {
    const rule = "outcome-impact@1";
    expect(analyzeSelection(choice, [entry("a", 1, "eligible"), entry("b", 2, "pending")], "a", rule)).toEqual({ winner: "a", blocking: [], reason: "decided" });
    // A pending nominee blocks (its verification decides the outcome), so an unrecoverable nominee can justify the unresolved refund.
    expect(analyzeSelection(choice, [entry("a", 1, "eligible"), entry("b", 2, "pending")], "b", rule)).toEqual({ winner: undefined, blocking: ["b"], reason: "unresolved-could-change-outcome" });
    expect(analyzeSelection(choice, [entry("b", 2, "pending")], "b", rule)).toEqual({ winner: undefined, blocking: ["b"], reason: "unresolved-could-change-outcome" });
    expect(analyzeSelection(choice, [entry("a", 1, "eligible")], undefined, rule)).toMatchObject({ winner: undefined, reason: "awaiting-nomination" });
    expect(analyzeSelection(choice, [entry("a", 1, "ineligible"), entry("b", 2, "pending")], undefined, rule)).toMatchObject({ winner: undefined, blocking: ["b"] });
    expect(analyzeSelection(choice, [entry("a", 1, "ineligible")], undefined, rule)).toMatchObject({ winner: null, reason: "no-eligible" });
  });
});

describe("historical equivalence", () => {
  // The rule before this milestone, kept verbatim as the oracle for unresolved-blocks@1.
  function previous(policy: { method: string; direction?: "min" | "max" }, entries: Candidate[], nomination?: string) {
    const byTime = (l: Candidate, r: Candidate) => l.at !== r.at ? (l.at < r.at ? -1 : 1) : l.id < r.id ? -1 : l.id > r.id ? 1 : 0;
    if (policy.method === "first-valid") {
      for (const item of [...entries].sort(byTime)) { if (item.eligibility === "pending") return undefined; if (item.eligibility === "eligible") return item.id; }
      return null;
    }
    if (entries.some(item => item.eligibility === "pending")) return undefined;
    const eligible = entries.filter(item => item.eligibility === "eligible");
    if (!eligible.length) return null;
    if (policy.method === "sponsor-choice") return eligible.find(item => item.id === nomination)?.id;
    if (eligible.some(item => typeof item.metric !== "number")) return undefined;
    eligible.sort((l, r) => l.metric !== r.metric ? (policy.direction === "min" ? l.metric! - r.metric! : r.metric! - l.metric!) : byTime(l, r));
    return eligible[0].id;
  }

  it("matches the previous rule on every small combination", () => {
    const states: Candidate["eligibility"][] = ["eligible", "ineligible", "pending"];
    const metrics = [undefined, 1, 2];
    let checked = 0;
    for (const policy of [firstValid, best("max"), best("min"), choice]) {
      for (const s1 of states) for (const s2 of states) for (const s3 of states) for (const m1 of metrics) for (const m2 of metrics) for (const nomination of [undefined, "a", "b"]) {
        const entries = [entry("a", 2, s1, m1), entry("b", 1, s2, m2), entry("c", 3, s3, 2)];
        expect(selectWinner(policy, entries, nomination)).toEqual(previous(policy, entries, nomination));
        checked++;
      }
    }
    expect(checked).toBe(4 * 27 * 9 * 3);
  });
});
