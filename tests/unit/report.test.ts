import { afterEach, describe, expect, it, vi } from "vitest";
import { PilotError } from "../../lib/platform/errors";
import { known, report } from "../../lib/platform/report";

describe("an unexpected error", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
  const written = () => {
    const spy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    return () => spy.mock.calls.map(([line]) => JSON.parse(String(line)));
  };
  const answer = new PilotError(503, "Vector could not read its records.", undefined, 2, "storage-unavailable");

  it("reaches the caller as a general answer, and the log with everything, under the same reference", () => {
    const lines = written();
    const cause = Object.assign(new Error('relation "vector_tasks" does not exist'), { code: "42P01" });
    const error = known(cause, "marketplace", answer);
    const [line] = lines();
    expect(line).toMatchObject({ error: "marketplace", code: "42P01", reference: expect.stringMatching(/^[0-9a-f]{8}$/), text: expect.stringContaining("does not exist") });
    expect(error).toMatchObject({ status: 503, message: `Vector could not read its records. Reference: ${line.reference}.`, retryAfter: 2, code: "storage-unavailable" });
  });

  it("passes on what was meant for the caller, and writes nothing", () => {
    const lines = written();
    const meant = new PilotError(404, "Task not found.");
    expect(known(meant, "marketplace", answer)).toBe(meant);
    expect(lines()).toEqual([]);
  });

  it("writes no password, key or path from an address", () => {
    const lines = written();
    report("chain", new Error("Request to https://base.example.com/v2/s3cr3t-key?x=1 failed, then postgresql://vector:hunter2@db:5432/vector, then \"http://anvil:8545\""));
    const [{ text }] = lines();
    expect(text).toContain("Request to https://base.example.com/… failed, then postgresql://db:5432/…, then \"http://anvil:8545\"");
    expect(text).not.toMatch(/s3cr3t|hunter2/);
  });

  it("is written once a minute while it lasts, and every answer names that line", () => {
    vi.useFakeTimers();
    const lines = written();
    const down = () => report("outage", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
    const first = down();
    expect([down(), down()]).toEqual([first, first]);
    expect(report("outage", new Error("something else"))).not.toBe(first);
    vi.advanceTimersByTime(61_000);
    expect(down()).not.toBe(first);
    expect(lines()).toHaveLength(3);
  });
});
