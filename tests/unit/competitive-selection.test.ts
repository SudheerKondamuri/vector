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

describe("selection with unresolved entries", () => {
  const entry = (id: string, minute: number, eligibility: "eligible" | "ineligible" | "pending", metric?: number) =>
    ({ id, at: `2026-12-02T10:${String(minute).padStart(2, "0")}:00.000Z`, eligibility, ...(metric === undefined ? {} : { metric }) });

  it("decides first-valid once every earlier entry is resolved, whatever happens to later ones", () => {
    expect(selectWinner({ method: "first-valid" }, [entry("late", 30, "pending"), entry("early", 10, "eligible")])).toBe("early");
    expect(selectWinner({ method: "first-valid" }, [entry("early", 10, "pending"), entry("late", 30, "eligible")])).toBeUndefined();
    expect(selectWinner({ method: "first-valid" }, [entry("early", 10, "ineligible"), entry("mid", 20, "pending"), entry("late", 30, "eligible")])).toBeUndefined();
    expect(selectWinner({ method: "first-valid" }, [entry("early", 10, "ineligible"), entry("late", 30, "ineligible")])).toBeNull();
  });

  it("keeps best-measured and sponsor-choice unresolved while any entry is pending", () => {
    expect(selectWinner({ method: "best-measured", direction: "max" }, [entry("leader", 10, "eligible", 100), entry("unknown", 20, "pending")])).toBeUndefined();
    expect(selectWinner({ method: "sponsor-choice" }, [entry("chosen", 10, "eligible"), entry("unknown", 20, "pending")], "chosen")).toBeUndefined();
    expect(selectWinner({ method: "best-measured", direction: "max" }, [entry("no-metric", 10, "eligible")])).toBeUndefined();
  });

  it("never treats unresolved verification as a reason to refund", () => {
    for (const method of ["first-valid", "best-measured", "sponsor-choice"] as const) {
      expect(selectWinner({ method, direction: "max" }, [entry("x", 10, "ineligible"), entry("y", 20, "pending")])).toBeUndefined();
    }
  });
});
