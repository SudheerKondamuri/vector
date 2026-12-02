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
