import { legacyWritesEnabled, refuseLegacyWrite } from "../platform/legacy.ts";
import { EXTERNAL_CREDENTIAL, type MarketplaceScope } from "../marketplace-access.ts";
import { authorizeExternalRoute } from "../pilot-server/marketplace-access.ts";
import { accessToken, requireUser } from "../pilot-server/auth.ts";
import { admitToAccounts } from "../competitive/admission.ts";
import { postgresSelected } from "../platform/database.ts";
import { PilotError } from "../pilot-server/errors.ts";
import { getPilotStore } from "../pilot-server/store.ts";
import { bootstrap, consentTask, createSubmission, createTask, getTask, listAccessibleTasks, recordReplayComparison, saveProfile, submissionDetail, taskBundle, taskHistory, walletChallenge } from "./service.ts";
import { recordTransaction, synchronizeTask, transactionPlan } from "./chain.ts";
import { validateRuntime } from "./runtime.ts";
import { inputObject } from "./model.ts";
import { canonicalJson, parseStrictJson } from "./canonical.ts";
import { EvidenceError } from "./evidence.ts";

const MAX_BYTES = 1024 * 1024;
const headers = { "cache-control": "private, no-store, max-age=0", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "same-origin", vary: "Cookie, Authorization", "content-type": "application/json; charset=utf-8" };
const json = (value: unknown, status = 200, extra = {}) => new Response(JSON.stringify(value), { status, headers: { ...headers, ...extra } });
function method(request: Request, ...allowed: string[]) { if (!allowed.includes(request.method)) throw new PilotError(405, "This method is not supported."); }
function empty(value: unknown) { inputObject(value, []); }
function boundary(request: Request, token?: string) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") throw new PilotError(415, "Use Content-Type: application/json.");
  // Non-browser bearer requests do not carry ambient cookie credentials. A browser
  // origin, when supplied, must still be the configured application origin.
  const origin = request.headers.get("origin");
  if (!request.headers.has("cookie") && token && EXTERNAL_CREDENTIAL.test(token) && !origin && !request.headers.has("sec-fetch-site")) return;
  const url = new URL(request.url); let expected = process.env.VECTOR_APP_ORIGIN;
  if (!expected) {
    const host = request.headers.get("host") || url.host;
    const local = new URL(`${url.protocol}//${host}`);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(local.hostname) || local.host !== host) throw new PilotError(403, "Configure the application origin.");
    expected = local.origin;
  }
  if (origin !== expected || request.headers.get("sec-fetch-site") === "cross-site") throw new PilotError(403, "Mutations require a same-origin request.");
}
async function body(request: Request) {
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new PilotError(413, "Request exceeds the 1 MiB limit.");
  if (!request.body) return {};
  const reader = request.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > MAX_BYTES) { await reader.cancel(); throw new PilotError(413, "Request exceeds the 1 MiB limit."); } chunks.push(next.value); }
  } finally { reader.releaseLock(); }
  try { return size ? parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size))) : {}; }
  catch { throw new PilotError(400, "Provide valid, unambiguous UTF-8 JSON."); }
}
function download(value: unknown, filename: string) { return new Response(canonicalJson(value), { headers: { ...headers, "content-disposition": `attachment; filename="${filename}"` } }); }
function marketplacePermission(method: string, path: string): MarketplaceScope | undefined {
  if (method === "GET") {
    if (/^tasks(?:\/[^/]+(?:\/(?:manifest|bundle|download))?)?$/.test(path)) return "tasks:read";
    if (/^submissions\/[^/]+(?:\/evidence)?$/.test(path)) return "submissions:read";
  }
  if (method === "POST") {
    if (/^tasks\/[^/]+\/(?:reserve|release)$/.test(path)) return "reservations:write";
    if (/^tasks\/[^/]+\/submissions$/.test(path)) return "submissions:write";
  }
}

export async function handleVectorRequest(request: Request): Promise<Response> {
  try {
    validateRuntime();
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/vector/")) throw new PilotError(404, "Endpoint not found.");
    const parts = url.pathname.slice(12).replace(/\/$/, "").split("/");
    if (parts.some(p => !/^[a-zA-Z0-9_-]+$/.test(p))) throw new PilotError(404, "Endpoint not found.");
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !legacyWritesEnabled()) refuseLegacyWrite("prototype");
    const path = parts.join("/"); const token = accessToken(request);
    if (postgresSelected()) await admitToAccounts(token);
    const credential = await authorizeExternalRoute(token, marketplacePermission(request.method, path));
    if (!credential) requireUser(await getPilotStore().read(), token);
    let value: unknown = {};
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) { boundary(request, token); value = await body(request); }
    if (path === "bootstrap") { method(request, "GET"); return json(await bootstrap(token)); }
    if (path === "profile/challenge") { method(request, "POST"); return json(await walletChallenge(value, token)); }
    if (path === "profile") { method(request, "POST", "PATCH"); return json(await saveProfile(value, token)); }
    if (path === "tasks") { method(request, "GET", "POST"); return request.method === "GET" ? json(await listAccessibleTasks(token)) : json(await createTask(value, token), 201); }
    if (parts[0] === "tasks" && parts.length === 2) { method(request, "GET"); return json(await getTask(parts[1], token)); }
    if (parts[0] === "tasks" && parts.length === 3) {
      const id = parts[1]; const action = parts[2];
      if (action === "manifest") { method(request, "GET"); return download((await getTask(id, token)).task.manifest, `vector-manifest-${id}.json`); }
      if (action === "history") {
        method(request, "GET");
        return download(await taskHistory(id, token), `vector-history-${id}.json`);
      }
      if (action === "bundle" || action === "download") { method(request, "GET"); return download(await taskBundle(id, token), `vector-task-${id}.json`); }
      method(request, "POST");
      if (action === "consent") return json(await consentTask(id, value, token));
      if (action === "sync") { empty(value); await synchronizeTask(id, token); return json(await getTask(id, token)); }
      if (action === "plan") return json(await transactionPlan(id, value, token));
      if (action === "transactions") return json(await recordTransaction(id, value, token));
      if (action === "submissions") { await synchronizeTask(id, token, false, "submissions:write"); return json(await createSubmission(id, value, request.headers.get("idempotency-key"), token), 201); }
      if (action === "reserve") {
        const input = inputObject(value, ["manifestHash", "payoutAddress"]);
        return json(await transactionPlan(id, { action: "reserve" }, token, { reservation: input }));
      }
      if (action === "release") { empty(value); return json(await transactionPlan(id, { action: "release" }, token, {})); }
    }
    if (parts[0] === "submissions" && parts.length >= 2 && parts.length <= 3) {
      const detail = await submissionDetail(parts[1], token);
      if (parts.length === 2) { method(request, "GET"); return json(detail); }
      if (parts[2] === "evidence") { method(request, "GET"); if (!detail.submission.bundle) throw new PilotError(409, "Verification has not produced a final evidence bundle yet."); return download(detail.submission.bundle, `vector-evidence-${parts[1]}.json`); }
      if (parts[2] === "compare") { method(request, "POST"); return json(await recordReplayComparison(parts[1], value, token)); }
      if (parts[2] === "challenges") { method(request, "POST"); const input = inputObject(value, ["reason", "criterionId"]); return json(await transactionPlan(detail.task.id, { ...input, action: "challenge" }, token)); }
    }
    throw new PilotError(404, "Endpoint not found.");
  } catch (error) {
    if (error instanceof EvidenceError) return json({ error: error.message, code: error.code, diagnosis: error.diagnosis }, 400);
    if (error instanceof PilotError) return json({ error: error.message, code: error.code ?? `http_${error.status}`, fields: error.fields }, error.status, error.retryAfter ? { "retry-after": String(error.retryAfter) } : {});
    return json({ error: "The request could not be completed. Try again or contact the workspace operator.", code: "internal_error" }, 500);
  }
}
