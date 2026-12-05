import { describe, expect, it } from "vitest";
import { handlePilotRequest } from "../../lib/pilot-server/http";

describe("legacy intake closure", () => {
  it.each(["publish", "reserve", "submissions"])("retires the %s route", async action => {
    const response = await handlePilotRequest(new Request(`http://127.0.0.1:3000/api/pilot/tasks/legacy-task/${action}`, {
      method: "POST", headers: { origin: "http://127.0.0.1:3000", "content-type": "application/json" }, body: "{}",
    }));
    expect(response.status).toBe(410);
  });
});

describe("retired legacy surfaces", () => {
  it("refuse every legacy domain write by default while account endpoints stay available", async () => {
    const previous = process.env.VECTOR_LEGACY_WRITES;
    delete process.env.VECTOR_LEGACY_WRITES;
    try {
      const { handlePilotRequest } = await import("../../lib/pilot-server/http");
      const { handleVectorRequest } = await import("../../lib/vector/http");
      const origin = "http://127.0.0.1:3000";
      const post = (path: string) => new Request(origin + path, { method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}" });
      for (const path of ["/api/pilot/tasks", "/api/pilot/tasks/x1234567/escrow-intent", "/api/pilot/escrows/x1234567/funding", "/api/pilot/submissions/x1234567/review", "/api/pilot/challenges/x1234567/resolve"]) {
        const response = await handlePilotRequest(post(path));
        expect(response.status, path).toBe(410);
        expect((await response.json()).error).toMatch(/read-only.*marketplace\/v2/);
      }
      const prototype = await handleVectorRequest(post("/api/vector/tasks"));
      expect(prototype.status).toBe(410);
      expect((await prototype.json()).code).toBe("legacy-retired");
      // Not a legacy write: reaches authentication instead of the retirement refusal.
      expect((await handlePilotRequest(post("/api/pilot/auth/logout"))).status).not.toBe(410);
      const { legacyWritesEnabled } = await import("../../lib/platform/legacy");
      expect(legacyWritesEnabled({ VECTOR_LEGACY_WRITES: "enabled", NODE_ENV: "production" })).toBe(false);
    } finally { if (previous !== undefined) process.env.VECTOR_LEGACY_WRITES = previous; }
  });
});
