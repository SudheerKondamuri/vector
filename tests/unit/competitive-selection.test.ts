import { describe, expect, it } from "vitest";
import { selectWinner } from "../../lib/competitive/selection";

const submissions = [
  { id: "c", at: "2026-12-02T10:00:00.000Z", eligibility: "eligible", metric: 12 },
  { id: "b", at: "2026-12-02T10:00:00.000Z", eligibility: "eligible", metric: 12 },
  { id: "a", at: "2026-12-02T09:00:00.000Z", eligibility: "ineligible", metric: 99 },
  { id: "d", at: "2026-12-02T09:50:00.000Z", eligibility: "eligible", metric: 4 },
] as const;

describe("competitive selection", () => {
  it("uses committed ranking and stable time/id ties", () => {
    expect(selectWinner({ method: "best-measured", direction: "max" }, [...submissions])).toBe("b");
    expect(selectWinner({ method: "best-measured", direction: "min" }, [...submissions])).toBe("d");
    expect(selectWinner({ method: "first-valid" }, [...submissions])).toBe("d");
  });

  it("distinguishes a provisional choice, pending eligibility and an established empty eligible set", () => {
    expect(selectWinner({ method: "sponsor-choice" }, [...submissions], "c")).toBe("c");
    expect(selectWinner({ method: "sponsor-choice" }, [...submissions], "a")).toBeUndefined();
    expect(selectWinner({ method: "first-valid" }, [{ ...submissions[0], eligibility: "pending" }])).toBeUndefined();
    expect(selectWinner({ method: "first-valid" }, [submissions[2]])).toBeNull();
  });
});
