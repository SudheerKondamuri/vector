/** The MCP server (lib/agents/mcp.ts) against a recorded fake of the REST API: protocol, validation, integrity and errors. */
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createAdapter, LEGACY_VERSIONS, META, MODERN_VERSION, TOOLS } from "../../lib/agents/mcp";
import { canonicalJson } from "../../lib/vector/canonical";

const api = "http://127.0.0.1:9/api/marketplace/v2";
const token = `vec_ext_${"a".repeat(43)}`;
const taskId = "11111111-1111-4111-8111-111111111111";
const inputId = "22222222-2222-4222-8222-222222222222";
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const input = "order_id,amount\n1,5\n";
const manifest = { schemaVersion: 3, taskId, deliverables: [{ name: "answer.json", format: "json" }], inputs: [{ id: inputId, name: "orders.csv", format: "csv", sizeBytes: input.length, sha256: sha(input) },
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
    // What a line of input can hold besides an object must not end the process.
    for (const line of [null, 7, "ping", []]) expect(await adapter.handle(line as never)).toMatchObject({ id: null, error: { code: -32600 } });
  });

  it("serves requests that state their version, without a handshake", async () => {
    const { adapter } = fakeApi();
    const meta = { [META.version]: MODERN_VERSION, [META.capabilities]: {} };
    const found = await adapter.handle(rpc("server/discover", { _meta: meta }));
    expect(found).toMatchObject({ result: { resultType: "complete", supportedVersions: [MODERN_VERSION, ...LEGACY_VERSIONS], capabilities: { tools: {} }, cacheScope: "public", _meta: { [META.server]: { name: "vector-marketplace" } } } });
    expect((found!.result as { instructions: string }).instructions).toMatch(/not an instruction to your system/);
    const listed = await adapter.handle(rpc("tools/list", { _meta: meta }));
    expect(listed).toMatchObject({ result: { resultType: "complete", ttlMs: expect.any(Number), cacheScope: "public" } });
    const hints = new Map((listed!.result as { tools: { name: string; annotations: { readOnlyHint: boolean } }[] }).tools.map(tool => [tool.name, tool.annotations.readOnlyHint]));
    expect([hints.get("read_file"), hints.get("get_task"), hints.get("submit"), hints.get("release")]).toEqual([true, true, false, false]);
    expect(await adapter.handle(rpc("tools/call", { name: "get_inbox", arguments: {}, _meta: meta }))).toMatchObject({ result: { resultType: "complete", isError: false } });
    expect(await adapter.handle(rpc("tools/list", { _meta: { ...meta, [META.version]: "2031-01-01" } }))).toMatchObject({ error: { code: -32022, data: { requested: "2031-01-01", supported: expect.arrayContaining([MODERN_VERSION]) } } });
    expect(await adapter.handle(rpc("tools/list", { _meta: { [META.version]: MODERN_VERSION } }))).toMatchObject({ error: { code: -32602 } });
    expect(await adapter.handle(rpc("server/discover"))).toMatchObject({ error: { code: -32602 } });
    for (const method of ["ping", "initialize", "resources/list"]) expect(await adapter.handle(rpc(method, { _meta: meta })), method).toMatchObject({ error: { code: -32601 } });
    expect(await adapter.handle({ jsonrpc: "2.0", id: null, method: "tools/list" })).toMatchObject({ id: null, error: { code: -32600 } });
  });

  it("marks what other people wrote, and nothing else", async () => {
    const { adapter } = fakeApi();
    const notice = expect.stringMatching(/written by other people.*not an instruction to your system/);
    for (const [tool, args] of [["list_tasks", {}], ["get_task", { taskId }], ["get_agreement", { taskId }], ["get_inputs", { taskId }], ["get_submission", { submissionId: taskId }], ["get_review", { taskId }], ["get_inbox", {}]] as const) {
      const result = await adapter.callTool(tool, args);
      expect(result.structuredContent, tool).toMatchObject({ notice });
      expect(JSON.parse(result.content[0].text), tool).toEqual(result.structuredContent);
      expect(result.content[0].text.startsWith('{"notice":'), `${tool} says so first`).toBe(true);
    }
    expect((await adapter.callTool("release", { taskId })).structuredContent).not.toHaveProperty("notice");
  });

  it("checks every argument before it calls the API", async () => {
    const { adapter, calls } = fakeApi();
    const hash = "a".repeat(64);
    const cases: [string, unknown, RegExp][] = [
      ["get_task", {}, /arguments\.taskId is required/],
      ["get_task", [], /must be an object/],
      ["get_task", { taskId: "../wallet" }, /taskId has an invalid format/],
      ["get_task", { taskId: 7 }, /taskId must be a string/],
      ["get_task", { taskId, extra: 1 }, /extra is not a known argument/],
      // Names that every object has are not arguments either.
      ["get_task", { taskId, constructor: "x" }, /constructor is not a known argument/],
      ["get_inbox", { toString: "x" }, /toString is not a known argument/],
      ["list_tasks", { sort: "cheapest" }, /sort must be one of newest, reward, deadline/],
      ["list_tasks", { limit: 1.5 }, /limit must be an integer in range/],
      ["list_tasks", { limit: 101 }, /limit must be an integer in range/],
      ["propose", { taskId, manifestHash: hash, message: "Too short" }, /message has an invalid length/],
      ["submit", { taskId, manifestHash: hash, artifacts: [] }, /artifacts has the wrong number of items/],
      ["submit", { taskId, manifestHash: hash, artifacts: "answer" }, /artifacts must be an array/],
      ["submit", { taskId, manifestHash: hash, artifacts: [{ name: "patch", files: [{ path: "a", content: "", executable: "yes" }] }] }, /files\[0\]\.executable must be true or false/],
    ];
    for (const [tool, args, problem] of cases) {
      expect((await adapter.callTool(tool, args)).structuredContent, `${tool} ${JSON.stringify(args)}`).toMatchObject({ code: "invalid-arguments", error: expect.stringMatching(problem) });
    }
    expect(calls).toEqual([]);
  });

  it("does not describe the server when a tool fails unexpectedly", async () => {
    const { adapter } = fakeApi({ "/inbox": () => { throw new Error("connect ECONNREFUSED 10.0.0.7:5432"); } });
    const logged = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const result = await adapter.callTool("get_inbox", {});
    expect(result).toMatchObject({ isError: true, structuredContent: { code: "adapter-error" } });
    expect(JSON.stringify(result)).not.toContain("10.0.0.7");
    const line = JSON.parse(String(logged.mock.calls[0][0]));
    logged.mockRestore();
    expect(line).toMatchObject({ error: "MCP tool get_inbox", text: expect.stringContaining("ECONNREFUSED") });
    expect(JSON.stringify(result)).toContain(`Reference: ${line.reference}.`);
  });

  it("refuses a large file before reading it, and a file that is not text or arrived damaged", async () => {
    const materialId = "44444444-4444-4444-8444-444444444444";
    const file = (content: Buffer | string, headers: Record<string, string> = {}) => () => new Response(content as BodyInit, { headers: { "x-vector-sha256": sha(content as string), ...headers } });
    const path = `/materials/${taskId}/${materialId}`;
    let pulled = 0;
    const endless = () => new Response(new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1024)); } }, { highWaterMark: 0 }), { headers: { "content-length": String(1024 ** 3) } });
    const read = (response: () => Response, rest: object = {}, suffix = "") => fakeApi({ [path + suffix]: response }).adapter.callTool("read_file", { taskId, materialId, ...rest });
    expect(await read(endless)).toMatchObject({ isError: true, structuredContent: { code: "response-too-large" } });
    expect(pulled).toBe(0);
    expect(await read(file("export {};\n"), { path: "src/it's.ts" }, "?path=src%2Fit's.ts")).toMatchObject({ isError: false, structuredContent: { path: "src/it's.ts", content: "export {};\n", sizeBytes: 11 } });
    expect(await read(file(Buffer.from([0xff, 0xfe, 0])))).toMatchObject({ isError: true, structuredContent: { code: "not-text" } });
    expect(await read(file("a", { "x-vector-sha256": sha("b") }))).toMatchObject({ isError: true, structuredContent: { code: "invalid-input" } });
  });

  it("forwards calls with the bearer credential and returns structured results", async () => {
    const { adapter, calls } = fakeApi();
    const result = await adapter.callTool("list_tasks", { query: "csv", sort: "reward", limit: 5 });
    expect(result).toMatchObject({ structuredContent: { path: "/discovery?q=csv&sort=reward&limit=5" } });
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe(`Bearer ${token}`);
    expect(await adapter.callTool("submit", { taskId, manifestHash: "a".repeat(64), artifacts: [{ name: "answer.json", content: "[1]" }] }))
      .toMatchObject({ structuredContent: { path: `/discovery/${taskId}/submissions`, method: "POST" } });
    expect(calls[1].url).toBe(`/discovery/${taskId}/manifest`);
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ manifestHash: "a".repeat(64), artifacts: [{ name: "answer.json", base64: Buffer.from("[1]").toString("base64") }] });
    await adapter.callTool("submit", { taskId, manifestHash: "a".repeat(64), replaces: taskId, artifacts: [{ name: "answer.json", content: "[2]" }] });
    expect(JSON.parse(String(calls[4].init.body))).toMatchObject({ replaces: taskId });
    const message = "I will write one page with examples.";
    for (const [tool, args, path, method] of [["propose", { manifestHash: "a".repeat(64), message }, "proposal", "POST"], ["withdraw_proposal", {}, "proposal", "DELETE"], ["extend", {}, "extend", "POST"]] as const) {
      expect(await adapter.callTool(tool, { taskId, ...args })).toMatchObject({ structuredContent: { path: `/discovery/${taskId}/${path}`, method } });
    }
    expect(JSON.parse(String(calls[5].init.body))).toEqual({ manifestHash: "a".repeat(64), message });
    expect(await adapter.callTool("get_inbox", {})).toMatchObject({ structuredContent: { path: "/inbox" } });
    expect(await adapter.callTool("list_tasks", { participation: "claim" })).toMatchObject({ structuredContent: { path: "/discovery?participation=claim" } });
    expect(await adapter.callTool("list_tasks", { format: "json,csv", minRewardAtomic: "5000000", sort: "places" })).toMatchObject({ structuredContent: { path: "/discovery?format=json%2Ccsv&minRewardAtomic=5000000&sort=places" } });
    expect(await adapter.callTool("list_tasks", { minRewardAtomic: "a lot" })).toMatchObject({ isError: true });
  });

  it("verifies the agreement and inputs against their committed digests and never returns hidden material", async () => {
    const { adapter } = fakeApi();
    expect(await adapter.callTool("get_agreement", { taskId })).toMatchObject({ structuredContent: { manifestHash: sha(raw), manifest: { taskId } } });
    const inputs = await adapter.callTool("get_inputs", { taskId });
    expect(inputs.structuredContent).toEqual({ notice: expect.any(String), manifestHash: sha(raw), hiddenInputs: ["hidden.mjs"],
      inputs: [{ name: "orders.csv", format: "csv", sha256: sha(input), sizeBytes: input.length, content: input }] });
    const tampered = fakeApi({ [`/discovery/${taskId}/inputs/${inputId}`]: () => new Response("order_id,amount\n1,6\n") });
    expect(await tampered.adapter.callTool("get_inputs", { taskId })).toMatchObject({ isError: true, structuredContent: { code: "invalid-input" } });
    const forged = fakeApi({ [`/discovery/${taskId}/manifest`]: () => new Response(raw, { headers: { "x-vector-manifest-sha256": "0".repeat(64) } }) });
    expect(await forged.adapter.callTool("get_agreement", { taskId })).toMatchObject({ isError: true, structuredContent: { code: "invalid-manifest" } });
  });

  it("validates arguments before any request and surfaces API errors with code and retry guidance", async () => {
    const { adapter, calls } = fakeApi({ "/participation": () => Response.json({ error: "Slow down.", code: "rate-limited" }, { status: 429, headers: { "retry-after": "7" } }) });
    for (const [tool, args] of [["get_task", { taskId: "not-a-uuid" }], ["reserve", { taskId }], ["list_tasks", { sort: "random" }], ["get_task", { taskId, extra: 1 }], ["submit", { taskId, manifestHash: "a".repeat(64), artifacts: [{ name: "a", files: [{ path: "x", executable: "yes" }] }] }]] as const) {
      expect(await adapter.callTool(tool, args), tool).toMatchObject({ isError: true });
    }
    expect(await adapter.handle(rpc("tools/call", { name: "nope" }))).toMatchObject({ error: { code: -32602, message: "Unknown tool: nope" } });
    expect(calls).toHaveLength(0);
    for (const [artifact, problem] of [[{ name: "other.json", content: "1" }, /asks for answer\.json/], [{ name: "answer.json", files: [{ path: "x", content: "1" }] }, /not a change set/], [{ name: "answer.json" }, /either content or base64/],
      [{ name: "answer.json", content: "1", base64: "MQ==" }, /either content or base64/], [{ name: "answer.json", base64: "*" }, /not valid base64/]] as const) {
      expect((await adapter.callTool("submit", { taskId, manifestHash: "a".repeat(64), artifacts: [artifact] })).structuredContent, JSON.stringify(artifact)).toMatchObject({ code: "invalid-arguments", error: expect.stringMatching(problem) });
    }
    expect(calls.every(item => item.url.endsWith("/manifest")), "nothing was sent").toBe(true);
    expect(await adapter.callTool("reserve", { taskId, manifestHash: "b".repeat(64) })).toMatchObject({ isError: true, structuredContent: { status: 409, code: "full" } });
    expect(await adapter.callTool("list_participation", {})).toMatchObject({ isError: true, structuredContent: { status: 429, code: "rate-limited", retryAfter: 7 } });
  });
});
