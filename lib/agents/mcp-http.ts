/**
 * The marketplace's MCP server over Streamable HTTP, at POST /api/mcp: an agent connects with this address and its operator's
 * external credential, and installs nothing. Stateless: every POST carries one message and gets one JSON answer. There are no
 * sessions and no streams, so GET and DELETE are refused.
 *
 * Tool calls go to the REST handler in this process, with the caller's credential and nothing else. Scopes, budgets and rules
 * are therefore the ones of the REST API. A browser session is not accepted here.
 */
import { admit } from "../competitive/admission.ts";
import { boundedBody, handleCompetitiveRequest } from "../competitive/http.ts";
import { EXTERNAL_CREDENTIAL } from "../marketplace-access.ts";
import { parseStrictJson } from "../platform/canonical.ts";
import { PilotError } from "../platform/errors.ts";
import { requireSameOrigin } from "../platform/request.ts";
import { createAdapter, isModern, LEGACY_VERSIONS, META, type Json } from "./mcp.ts";

const HEADERS = { "cache-control": "private, no-store", "x-content-type-options": "nosniff", vary: "Authorization" };
/** As much as a submission over the REST API, written as JSON text. */
const MAX_MESSAGE = 6 * 1024 * 1024;

const answer = (value: Json, status: number, extra: Record<string, string> = {}) => Response.json(value, { status, headers: { ...HEADERS, ...extra } });
const refuse = (status: number, code: number, message: string, extra?: Record<string, string>, id: unknown = null) => answer({ jsonrpc: "2.0", id, error: { code, message } }, status, extra);

/** A header value, which a client may send as `=?base64?…?=` when it has characters that headers cannot carry. */
function header(request: Request, name: string) {
  const value = request.headers.get(name)?.trim();
  const encoded = value && /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value)?.[1];
  return encoded === undefined || encoded === "" ? value : Buffer.from(encoded, "base64").toString("utf8");
}

/** The first disagreement between the headers, which proxies read, and the message, which is what is done. */
function mismatch(request: Request, message: Json) {
  const params = (message.params ?? {}) as Json;
  const expected: [string, unknown][] = [["MCP-Protocol-Version", (params._meta as Json | undefined)?.[META.version]], ["Mcp-Method", message.method]];
  if (message.method === "tools/call") expected.push(["Mcp-Name", params.name]);
  return expected.find(([name, value]) => typeof value === "string" && header(request, name) !== value)?.[0];
}

export async function handleMcpRequest(request: Request): Promise<Response> {
  if (request.method !== "POST") return refuse(405, -32600, "Send each message with POST. This server has no sessions and no event streams.", { allow: "POST" });
  try {
    // Programs send no Origin. A web page does, and only Vector's own may call this.
    if (request.headers.has("origin")) requireSameOrigin(request);
    const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const unknown = () => refuse(401, 401, "Send an external API credential: Authorization: Bearer vec_ext_... Create one under Developers.", { "www-authenticate": 'Bearer realm="vector"' });
    if (!token || !EXTERNAL_CREDENTIAL.test(token)) return unknown();
    // Charged before the body is read, like every request of the REST API.
    if (!(await admit(token, "read")).principal) return unknown();
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return refuse(415, -32600, "Send application/json.");
    const text = await boundedBody(request, MAX_MESSAGE);
    let message: Json;
    try { message = parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(text)) as Json; }
    catch { return refuse(400, -32700, "Send one valid JSON-RPC message."); }
    if (!message || typeof message !== "object" || Array.isArray(message)) return refuse(400, -32600, "Send one JSON-RPC message at a time.");

    const modern = isModern(message);
    if (modern) {
      const name = mismatch(request, message);
      if (name) return refuse(400, -32020, `The ${name} header does not match the message.`, {}, message.id ?? null);
    } else {
      const version = header(request, "mcp-protocol-version");
      if (version && !LEGACY_VERSIONS.includes(version)) return refuse(400, -32602, `_meta["${META.version}"] is required with protocol version ${version.slice(0, 20)}.`, {}, message.id ?? null);
    }
    // The address is only a name: nothing leaves this process.
    const local: typeof fetch = async (url, init) => handleCompetitiveRequest(new Request(url as string, init));
    const response = await createAdapter({ api: "http://vector.internal/api/marketplace/v2", token, fetch: local }).handle(message);
    if (!response) return new Response(null, { status: 202, headers: HEADERS });
    const code = (response.error as { code: number } | undefined)?.code;
    // An earlier client would take 404 for a lost session, so it gets the error in an ordinary answer.
    return answer(response, code === undefined ? 200 : code === -32600 ? 400 : !modern ? 200 : code === -32601 ? 404 : 400);
  } catch (error) {
    if (error instanceof PilotError) return refuse(error.status, error.status, error.message, error.retryAfter ? { "retry-after": String(error.retryAfter) } : {});
    console.error("[mcp]", error instanceof Error ? error.message : error);
    return refuse(500, -32603, "The request could not be completed.");
  }
}
