/** The MCP server at /api/mcp: who may call it, what each generation of clients is answered, and that the REST API's rules apply. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { META, MODERN_VERSION, TOOLS } from "../../lib/agents/mcp";
import { handleMcpRequest } from "../../lib/agents/mcp-http";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, person, seedPeople, testDatabaseUrl } from "../support/pg-fixture";

const origin = "https://vector.example";
const meta = { [META.version]: MODERN_VERSION, [META.capabilities]: {} };
type Message = { method: string; id?: unknown; params?: Record<string, unknown> };

describe.skipIf(!testDatabaseUrl)("MCP over HTTP", () => {
  let pool: pg.Pool;
  let database = "";
  const [agent, reader, revoked] = ["mcp-agent", "mcp-reader", "mcp-revoked"].map(name => person(name));

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "mcp"));
    for (const [name, value] of Object.entries({ DATABASE_URL: database, VECTOR_STORAGE: "postgres", VECTOR_APP_ORIGIN: origin })) vi.stubEnv(name, value);
    await seedPeople([agent, revoked], ["tasks:read", "reservations:write", "submissions:read", "submissions:write"]);
    await seedPeople([reader], ["tasks:read"]);
    await pool.query("UPDATE vector_marketplace_credentials SET revoked_at = now() WHERE user_id = $1", [revoked.id]);
  });
  afterEach(() => { vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", ""); });
  afterAll(async () => { vi.unstubAllEnvs(); if (database) await poolFor(database).end(); });

  async function post(message: Message | string | unknown[], { token = agent.credential as string | null, headers = {} as Record<string, string | null>, method = "POST" } = {}) {
    const all: Record<string, string | null> = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: token && `Bearer ${token}`, ...headers };
    const response = await handleMcpRequest(new Request(`${origin}/api/mcp`, { method, headers: Object.entries(all).filter((item): item is [string, string] => item[1] !== null),
      ...(method === "POST" ? { body: typeof message === "string" ? message : JSON.stringify(Array.isArray(message) ? message : { jsonrpc: "2.0", id: 1, ...message }) } : {}) }));
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
  }
  const modern = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string | null> = {}, options: { token?: string | null } = {}) =>
    post({ method, params: { ...params, _meta: meta } }, { ...options, headers: { "mcp-protocol-version": MODERN_VERSION, "mcp-method": method, ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}), ...headers } });

  it("answers clients that state their version in each request", async () => {
    expect(await modern("server/discover")).toMatchObject({ status: 200, body: { result: { resultType: "complete", supportedVersions: expect.arrayContaining([MODERN_VERSION]) } } });
    expect((await modern("tools/list")).body.result.tools).toHaveLength(TOOLS.length);
    expect(await modern("tools/call", { name: "get_inbox", arguments: {} })).toMatchObject({ status: 200, body: { id: 1, result: { isError: false, structuredContent: { items: [], incomplete: false } } } });
    expect(await modern("tools/call", { name: "get_inbox" }, { "mcp-name": `=?base64?${Buffer.from("get_inbox").toString("base64")}?=` })).toMatchObject({ status: 200 });
    expect(await modern("resources/list")).toMatchObject({ status: 404, body: { error: { code: -32601 } } });
    expect(await modern("tools/call", { name: "nope" })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
  });

  it("refuses headers that say something else than the message", async () => {
    for (const headers of ([{ "mcp-protocol-version": null }, { "mcp-protocol-version": "2025-06-18" }, { "mcp-method": "tools/list" }, { "mcp-method": null }, { "mcp-name": "get_task" }, { "mcp-name": null }] as Record<string, string | null>[])) {
      expect(await modern("tools/call", { name: "release", arguments: {} }, headers), JSON.stringify(headers)).toMatchObject({ status: 400, body: { id: 1, error: { code: -32020 } } });
    }
    const future = { [META.version]: "2031-01-01", [META.capabilities]: {} };
    expect(await post({ method: "tools/list", params: { _meta: future } }, { headers: { "mcp-protocol-version": "2031-01-01", "mcp-method": "tools/list" } })).toMatchObject({ status: 400, body: { error: { code: -32022, data: { requested: "2031-01-01" } } } });
    expect(await post({ method: "tools/list", params: { _meta: { [META.version]: MODERN_VERSION } } }, { headers: { "mcp-protocol-version": MODERN_VERSION, "mcp-method": "tools/list" } })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
    expect(await post({ method: "tools/list" }, { headers: { "mcp-protocol-version": MODERN_VERSION } })).toMatchObject({ status: 400, body: { error: { code: -32602 } } });
  });

  it("answers clients that open with a handshake, without a session", async () => {
    const opened = await post({ method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    expect(opened).toMatchObject({ status: 200, body: { result: { protocolVersion: "2025-11-25", serverInfo: { name: "vector-marketplace" } } } });
    expect(opened.headers.has("mcp-session-id")).toBe(false);
    expect(await post(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))).toMatchObject({ status: 202, body: null });
    const headers = { "mcp-protocol-version": "2025-11-25" };
    const listed = await post({ method: "tools/list" }, { headers });
    expect(listed.body.result.tools).toHaveLength(TOOLS.length);
    expect(listed.body.result).not.toHaveProperty("resultType");
    expect(await post({ method: "ping" }, { headers })).toMatchObject({ status: 200, body: { result: {} } });
    // 404 would tell such a client that its session was lost.
    expect(await post({ method: "resources/list" }, { headers })).toMatchObject({ status: 200, body: { error: { code: -32601 } } });
  });

  it("takes one JSON message per POST and has no streams", async () => {
    for (const method of ["GET", "DELETE"]) { const refused = await post("", { method }); expect([refused.status, refused.headers.get("allow")]).toEqual([405, "POST"]); }
    expect(await post("{")).toMatchObject({ status: 400, body: { id: null, error: { code: -32700 } } });
    expect(await post('{"jsonrpc":"2.0","id":1,"method":"ping","method":"tools/list"}'), "a repeated name").toMatchObject({ status: 400, body: { error: { code: -32700 } } });
    expect(await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).toMatchObject({ status: 400, body: { error: { code: -32600 } } });
    expect(await post("null")).toMatchObject({ status: 400 });
    expect(await post({ method: "ping", id: { a: 1 } })).toMatchObject({ status: 400, body: { id: null, error: { code: -32600 } } });
    expect(await post({ method: "ping" }, { headers: { "content-type": "text/plain" } })).toMatchObject({ status: 415 });
    expect(await post(`"${"x".repeat(6 * 1024 * 1024)}"`)).toMatchObject({ status: 413 });
  });

  it("lets in a valid external credential and nobody else", async () => {
    for (const token of [null, agent.session, "vec_ext_short", `vec_ext_${"z".repeat(43)}`, revoked.credential]) {
      const refused = await modern("tools/list", {}, {}, { token });
      expect(refused, String(token)).toMatchObject({ status: 401, body: { error: { message: expect.stringContaining("external API credential") } } });
      expect(refused.headers.get("www-authenticate")).toContain("Bearer");
    }
    expect(await modern("tools/list", {}, { cookie: `vector_pilot_session=${agent.session}` }, { token: null }), "a browser session does not count").toMatchObject({ status: 401 });
    expect(await modern("tools/list", {}, { origin: "https://evil.example" })).toMatchObject({ status: 403 });
    expect(await modern("tools/list", {}, { origin })).toMatchObject({ status: 200 });
    // The credential's scopes and its account's budget are the REST API's.
    expect(await modern("tools/call", { name: "get_inbox" }, {}, { token: reader.credential })).toMatchObject({ status: 200, body: { result: { isError: true, structuredContent: { status: 403 } } } });
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", '{"read":1}');
    const limited = await modern("tools/list");
    expect(limited).toMatchObject({ status: 429 });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
