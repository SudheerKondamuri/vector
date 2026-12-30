import { afterEach, describe, expect, it, vi } from "vitest";
import { AWAY, unexplained, vectorApi, VectorApiError } from "../../lib/app-data/client";
import { readText } from "../../lib/app-data/work";

afterEach(() => { vi.unstubAllGlobals(); });
const answer = (status: number, body: string, headers: Record<string, string> = {}) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status, headers })));
const failed = async () => { const error = await vectorApi.listApiCredentials().catch((reason: unknown) => reason); expect(error).toBeInstanceOf(VectorApiError); return error as VectorApiError; };

describe("what somebody reads when a request fails", () => {
  it("is the server's own reason, with everything that belongs to it", async () => {
    answer(409, JSON.stringify({ error: "This text was changed in another window.", code: "revision-conflict", fields: { title: "Too long." } }), { "content-type": "application/json" });
    expect(await failed()).toMatchObject({ status: 409, message: "This text was changed in another window.", code: "revision-conflict", fields: { title: "Too long." } });
  });

  it("is a sentence when a proxy answers with a page of its own", async () => {
    answer(502, "<html><h1>502 Bad Gateway</h1></html>", { "content-type": "text/html" });
    expect(await failed()).toMatchObject({ status: 502, message: "Vector cannot answer right now. Try again in a moment." });
    answer(413, "", {});
    expect((await failed()).message).toBe("This is too large to be sent.");
    answer(429, "slow down", { "retry-after": "17" });
    expect(await failed()).toMatchObject({ status: 429, retryAfter: 17, message: "These were too many requests at once. Wait a minute, then try again." });
  });

  it("keeps the status where nothing else is known", async () => {
    answer(403, "{ not json", { "content-type": "application/json" });
    expect((await failed()).message).toBe(unexplained(403));
    expect(unexplained(403)).toContain("403");
  });

  it("is a sentence too when a file does not come", async () => {
    const file = async () => { const error = await readText("/file", 10).catch((reason: unknown) => reason); expect(error).toBeInstanceOf(VectorApiError); return (error as VectorApiError).message; };
    answer(403, JSON.stringify({ error: "Only whoever takes part can open this file." })); expect(await file()).toBe("Only whoever takes part can open this file.");
    answer(502, "<html>"); expect(await file()).toBe(unexplained(502));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); })); expect(await file()).toBe(AWAY);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => { throw new TypeError("network error"); } }))); expect(await file()).toBe(AWAY);
  });

  it("says that Vector is not there when nothing answers", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("NetworkError when attempting to fetch resource."); }));
    expect(await failed()).toMatchObject({ status: 0, message: AWAY });
  });
});
