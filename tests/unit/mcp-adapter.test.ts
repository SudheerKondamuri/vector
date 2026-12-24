/** The MCP adapter (cli/mcp.ts) against a recorded fake of the REST API: protocol, validation, integrity and errors. */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { createAdapter, TOOLS } from "../../cli/mcp";
import { canonicalJson } from "../../lib/vector/canonical";

const api = "http://127.0.0.1:9/api/marketplace/v2";
const token = `vec_ext_${"a".repeat(43)}`;
const taskId = "11111111-1111-4111-8111-111111111111";
const inputId = "22222222-2222-4222-8222-222222222222";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const input = "order_id,amount\n1,5\n";
const manifest = { schemaVersion: 3, taskId, inputs: [{ id: inputId, name: "orders.csv", format: "csv", sizeBytes: input.length, sha256: sha(input) },
  { id: "33333333-3333-4333-8333-333333333333", name: "hidden.mjs", visibility: "hidden", sizeBytes: 10, sha256: "0".repeat(64) }] };
const raw = canonicalJson(manifest);

function fakeApi(overrides: Record<string, () => Response> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = String(url).slice(api.length);
    calls.push({ url: path, init });
    if (overrides[path]) return overrides[path]();
    if (path === `/discovery/${taskId}/manifest`) return new Response(raw, { headers: { "x-vector-manifest-sha256": sha(raw) } });
    if (path === `/discovery/${taskId}/inputs/${inputId}`) return new Response(input);
    if (path === `/discovery/${taskId}/reserve`) return Response.json({ error: "Every submission slot is taken.", code: "full" }, { status: 409 });
    return Response.json({ path, method: init.method ?? "GET" });
  };
  return { calls, adapter: createAdapter({ api, token, fetch: fetcher as typeof fetch }) };
}
const rpc = (method: string, params?: unknown, id: number | undefined = 1) => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, ...(params ? { params } : {}) });

describe("MCP adapter", () => {
  it("refuses session tokens and non-v2 API URLs", () => {
    expect(() => createAdapter({ api, token: "session-token-value" })).toThrow(/external API credential/);
    expect(() => createAdapter({ api: "http://127.0.0.1:9/api/pilot", token })).toThrow(/marketplace\/v2/);
  });

  it("speaks MCP: initialize, tools/list, notifications and unknown methods", async () => {
    const { adapter } = fakeApi();
    expect(await adapter.handle(rpc("initialize", { protocolVersion: "2025-06-18" }))).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
    expect(await adapter.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const listed = await adapter.handle(rpc("tools/list"));
    expect((listed!.result as { tools: { name: string }[] }).tools.map(tool => tool.name)).toEqual(TOOLS.map(tool => tool.name));
    expect(TOOLS.map(tool => tool.name)).not.toContain("sign");
    expect(await adapter.handle(rpc("resources/list"))).toMatchObject({ error: { code: -32601 } });
    expect(await adapter.handle({ id: 2, method: "ping" })).toMatchObject({ error: { code: -32600 } });
  });

  it("forwards calls with the bearer credential and returns structured results", async () => {
    const { adapter, calls } = fakeApi();
    const result = await adapter.callTool("list_tasks", { query: "csv", sort: "reward", limit: 5 });
    expect(result).toMatchObject({ structuredContent: { path: "/discovery?q=csv&sort=reward&limit=5" } });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${token}`);
    expect(await adapter.callTool("submit", { taskId, manifestHash: "a".repeat(64), artifacts: [{ name: "answer.json", content: "[1]" }] }))
      .toMatchObject({ structuredContent: { path: `/discovery/${taskId}/submissions`, method: "POST" } });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ manifestHash: "a".repeat(64), artifacts: [{ name: "answer.json", base64: Buffer.from("[1]").toString("base64") }] });
    await adapter.callTool("submit", { taskId, manifestHash: "a".repeat(64), replaces: taskId, artifacts: [{ name: "answer.json", content: "[2]" }] });
    expect(JSON.parse(String(calls[2].init.body))).toMatchObject({ replaces: taskId });
    const message = "I will write one page with examples.";
    for (const [tool, args, path, method] of [["propose", { manifestHash: "a".repeat(64), message }, "proposal", "POST"], ["withdraw_proposal", {}, "proposal", "DELETE"], ["extend", {}, "extend", "POST"]] as const) {
      expect(await adapter.callTool(tool, { taskId, ...args })).toMatchObject({ structuredContent: { path: `/discovery/${taskId}/${path}`, method } });
    }
    expect(JSON.parse(String(calls[3].init.body))).toEqual({ manifestHash: "a".repeat(64), message });
    expect(await adapter.callTool("get_inbox", {})).toMatchObject({ structuredContent: { path: "/inbox" } });
    expect(await adapter.callTool("list_tasks", { participation: "claim" })).toMatchObject({ structuredContent: { path: "/discovery?participation=claim" } });
  });

  it("verifies the agreement and inputs against their committed digests and never returns hidden material", async () => {
    const { adapter } = fakeApi();
    expect(await adapter.callTool("get_agreement", { taskId })).toMatchObject({ structuredContent: { manifestHash: sha(raw), manifest: { taskId } } });
    const inputs = await adapter.callTool("get_inputs", { taskId });
    expect(inputs.structuredContent).toEqual({ manifestHash: sha(raw), hiddenInputs: ["hidden.mjs"],
      inputs: [{ name: "orders.csv", format: "csv", sha256: sha(input), sizeBytes: input.length, content: input }] });
    const tampered = fakeApi({ [`/discovery/${taskId}/inputs/${inputId}`]: () => new Response("order_id,amount\n1,6\n") });
    expect(await tampered.adapter.callTool("get_inputs", { taskId })).toMatchObject({ isError: true, structuredContent: { code: "invalid-input" } });
    const forged = fakeApi({ [`/discovery/${taskId}/manifest`]: () => new Response(raw, { headers: { "x-vector-manifest-sha256": "0".repeat(64) } }) });
    expect(await forged.adapter.callTool("get_agreement", { taskId })).toMatchObject({ isError: true, structuredContent: { code: "invalid-manifest" } });
  });

  it("validates arguments before any request and surfaces API errors with code and retry guidance", async () => {
    const { adapter, calls } = fakeApi({ "/participation": () => Response.json({ error: "Slow down.", code: "rate-limited" }, { status: 429, headers: { "retry-after": "7" } }) });
    for (const [tool, args] of [["get_task", { taskId: "not-a-uuid" }], ["reserve", { taskId }], ["list_tasks", { sort: "random" }], ["get_task", { taskId, extra: 1 }], ["nope", {}]] as const) {
      expect(await adapter.callTool(tool, args), tool).toMatchObject({ isError: true });
    }
    expect(calls).toHaveLength(0);
    expect(await adapter.callTool("reserve", { taskId, manifestHash: "b".repeat(64) })).toMatchObject({ isError: true, structuredContent: { status: 409, code: "full" } });
    expect(await adapter.callTool("list_participation", {})).toMatchObject({ isError: true, structuredContent: { status: 429, code: "rate-limited", retryAfter: 7 } });
  });
});
