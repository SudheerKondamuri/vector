import { isLegacyPilotWrite, legacyWritesEnabled, refuseLegacyWrite } from "../platform/legacy.ts";
import { accessToken, createInvitation, currentUser, e2eMailbox, forgotPassword, login, logout, logoutAll, register, resendVerification, resetPassword, sessionCookie, verifyEmail } from "./auth";
import { EXTERNAL_CREDENTIAL, type MarketplaceScope } from "../marketplace-access";
import { requireMarketplace, authorizeExternalRoute, createApiToken, grantReviewer, listApiTokens, listReviewerGrants, reviews, revokeApiToken, revokeReviewer } from "./marketplace-access";
import { requireSameOrigin } from "./origin";
import { clientAddress, publicBrowsing, signUpTerms } from "../platform/request.ts";
import { admitToAccounts } from "../competitive/admission.ts";
import { postgresSelected } from "../platform/database.ts";
import { errorCode, PilotError } from "./errors";
import { known as expected } from "../platform/report.ts";
import { getPilotStore } from "./store";
import { archiveTask, createTask, editTask, exportTask, getProfile, getTask, inspectMarketplaceTask, listTasks, marketplaceProfiles, openChallenge, recordReport, referenceBundle, releaseTaskReservation, reviewSubmission, submissionArtifact, submissionResult, taskMaterials, updateLedger, updateProfile, verifySubmission } from "./service";
import { createEscrowIntent, getEscrow, recordChallengeTransaction, recordFinalization, recordFunding, recordReleaseRequest } from "./settlement";
import { object, onlyKeys } from "./validation";

export const MAX_REQUEST_BYTES = 512 * 1024;
const securityHeaders = {
  "cache-control": "private, no-store, max-age=0",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  vary: "Cookie, Authorization",
};

function json(value: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), { status, headers: { ...securityHeaders, "content-type": "application/json; charset=utf-8", ...headers } });
}

function attachment(content: string, type: string, filename: string): Response {
  return new Response(content, { headers: { ...securityHeaders, "content-type": type, "content-disposition": `attachment; filename="${filename}"` } });
}

function mutationBoundary(request: Request, external: boolean): void {
  const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new PilotError(415, "Mutations require Content-Type: application/json.");
  const origin = request.headers.get("origin");
  if (external && !origin && !request.headers.has("cookie") && !request.headers.has("sec-fetch-site")) return;
  requireSameOrigin(request);
}

async function body(request: Request): Promise<unknown> {
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_REQUEST_BYTES)) throw new PilotError(413, "The request exceeds the 512 KiB payload limit.");
  if (!request.body) return {};
  const reader = request.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new PilotError(413, "The request exceeds the 512 KiB payload limit.");
      }
      chunks.push(result.value);
    }
  } finally { reader.releaseLock(); }
  if (!size) return {};
  const content = Buffer.concat(chunks, size);
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(content);
    return JSON.parse(raw);
  } catch { throw new PilotError(400, "Provide valid UTF-8 JSON."); }
}

function empty(value: unknown): void { onlyKeys(object(value), []); }

function supportedMethod(request: Request, methods: string[]): void {
  if (!methods.includes(request.method)) throw new PilotError(405, "This method is not supported for the requested endpoint.");
}

function marketplacePermission(method: string, parts: string[]): MarketplaceScope | "status" | undefined {
  const path = parts.join("/");
  if (method === "GET") {
    if (path === "auth/credential") return "status";
    if (path === "marketplace/tasks" || /^tasks(?:\/[^/]+(?:\/materials)?)?$/.test(path)) return "tasks:read";
    if (/^submissions\/[^/]+(?:\/(?:artifact|evidence))?$/.test(path)) return "submissions:read";
  }
  if (method === "POST" && parts.length === 3 && parts[0] === "tasks") {
    if (["reserve", "release-reservation"].includes(parts[2])) return "reservations:write";
    if (parts[2] === "submissions") return "submissions:write";
  }
}

async function legacyDiscovery(token?: string): Promise<never[]> {
  requireMarketplace(await getPilotStore().read(), token, "tasks:read");
  return [];
}

/** Routes for somebody who is not signed in. They read only what they need. */
const PUBLIC_ROUTES = new Set(["auth", "auth/register", "auth/login", "auth/logout", "auth/verify-email", "auth/forgot-password", "auth/reset-password", "auth/e2e-mailbox", "reference"]);

/** Framework-independent request entry point, exercised against isolated storage in tests. */
export async function handlePilotRequest(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/pilot/")) throw new PilotError(404, "Endpoint not found.");
    const parts = url.pathname.slice("/api/pilot/".length).replace(/\/$/, "").split("/");
    if (parts.some(part => !/^[a-zA-Z0-9_-]+$/.test(part))) throw new PilotError(404, "Endpoint not found.");
    const path = parts.join("/");
    if (isLegacyPilotWrite(request.method, parts) && !legacyWritesEnabled()) refuseLegacyWrite("pilot");
    const token = accessToken(request);
    const external = Boolean(token && EXTERNAL_CREDENTIAL.test(token));
    if (postgresSelected() && (external || !PUBLIC_ROUTES.has(path))) await admitToAccounts(token);
    const credential = await authorizeExternalRoute(token, marketplacePermission(request.method, parts));
    let value: unknown;
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      mutationBoundary(request, external);
      value = await body(request);
    }

    if (path === "auth/credential") {
      supportedMethod(request, ["GET"]);
      if (!credential) throw new PilotError(401, "Use a restricted marketplace credential.");
      return json({ credential });
    }
    if (path === "admin/reviewers") {
      supportedMethod(request, ["GET", "POST"]);
      return request.method === "GET" ? json(await listReviewerGrants(token)) : json(await grantReviewer(value, token), 201);
    }
    if (parts[0] === "admin" && parts[1] === "reviewers" && parts.length === 3) {
      supportedMethod(request, ["DELETE"]);
      empty(value);
      return json(await revokeReviewer(parts[2], token));
    }
    if (path === "auth") {
      supportedMethod(request, ["GET"]);
      const user = await currentUser(token);
      return json({ user: user && { ...user, reviews: await reviews(user.id) }, access: { browsing: publicBrowsing(), signUp: signUpTerms() } });
    }
    if (path === "auth/register" || path === "auth/login") {
      supportedMethod(request, ["POST"]);
      const source = clientAddress(request);
      const result = path === "auth/register" ? await register(value, source) : await login(value, source);
      return json({ user: result.user }, path === "auth/register" ? 201 : 200, { "set-cookie": sessionCookie(request, result.token) });
    }
    if (path === "auth/logout") {
      supportedMethod(request, ["POST"]);
      empty(value);
      await logout(token);
      return json({ user: null }, 200, { "set-cookie": sessionCookie(request) });
    }
    if (path === "auth/logout-all") {
      supportedMethod(request, ["POST"]);
      empty(value);
      await logoutAll(token);
      return json({ user: null }, 200, { "set-cookie": sessionCookie(request) });
    }
    if (path === "auth/verify-email") {
      supportedMethod(request, ["POST"]);
      return json(await verifyEmail(value, clientAddress(request)));
    }
    if (path === "auth/resend-verification") {
      supportedMethod(request, ["POST"]);
      empty(value);
      return json(await resendVerification(token));
    }
    if (path === "auth/e2e-mailbox") {
      supportedMethod(request, ["GET"]);
      return json(await e2eMailbox(url.searchParams.get("email")));
    }
    if (path === "auth/api-tokens") {
      supportedMethod(request, ["GET", "POST"]);
      return request.method === "GET" ? json(await listApiTokens(token)) : json(await createApiToken(value, token), 201);
    }
    if (parts[0] === "auth" && parts[1] === "api-tokens" && parts.length === 3) {
      supportedMethod(request, ["POST"]);
      empty(value);
      return json(await revokeApiToken(parts[2], token));
    }
    if (path === "auth/forgot-password") {
      supportedMethod(request, ["POST"]);
      return json(await forgotPassword(value, clientAddress(request)));
    }
    if (path === "auth/reset-password") {
      supportedMethod(request, ["POST"]);
      return json(await resetPassword(value, clientAddress(request)));
    }
    if (path === "auth/invitations") {
      supportedMethod(request, ["POST"]);
      return json(await createInvitation(value, token), 201);
    }
    if (path === "reference") {
      supportedMethod(request, ["GET"]);
      return json(referenceBundle());
    }
    if (path === "profile") {
      supportedMethod(request, ["GET", "PATCH"]);
      return request.method === "GET" ? json({ profile: await getProfile(token) }) : json({ profile: await updateProfile(value, token) });
    }
    if (path === "marketplace/tasks") {
      supportedMethod(request, ["GET"]);
      return json({ tasks: await legacyDiscovery(token) });
    }
    if (path === "marketplace/profiles") {
      supportedMethod(request, ["GET"]);
      return json(await marketplaceProfiles(url.searchParams.get("q") || "", token));
    }
    if (path === "tasks") {
      supportedMethod(request, ["GET", "POST"]);
      return request.method === "GET" ? json(external ? { tasks: await legacyDiscovery(token) } : await listTasks(token)) : json({ task: await createTask(value, token) }, 201);
    }
    if (parts[0] === "tasks" && parts.length === 2) {
      supportedMethod(request, ["GET", "PATCH"]);
      return request.method === "GET" ? json(external ? await inspectMarketplaceTask(parts[1], token) : await getTask(parts[1], token)) : json({ task: await editTask(parts[1], value, token) });
    }
    if (parts[0] === "tasks" && parts.length === 3) {
      const id = parts[1];
      if (parts[2] === "materials") {
        supportedMethod(request, ["GET"]);
        return json(await taskMaterials(id, token));
      }
      if (["publish", "reserve", "submissions"].includes(parts[2])) {
        supportedMethod(request, ["POST"]);
        throw new PilotError(410, "Legacy pilot intake is closed. Create a private competitive draft in Workspace.");
      }
      if (parts[2] === "archive") {
        supportedMethod(request, ["POST"]);
        empty(value);
        return json({ task: await archiveTask(id, token) });
      }
      if (parts[2] === "ledger") {
        supportedMethod(request, ["PATCH"]);
        return json({ task: await updateLedger(id, value, token) });
      }
      if (parts[2] === "release-reservation") {
        supportedMethod(request, ["POST"]);
        empty(value);
        return json(await releaseTaskReservation(id, token));
      }
      if (parts[2] === "escrow-intent") {
        supportedMethod(request, ["POST"]);
        return json({ escrow: await createEscrowIntent(id, value, token) }, 201);
      }
      if (parts[2] === "export") {
        supportedMethod(request, ["GET"]);
        const result = await exportTask(id, url.searchParams.get("format") ?? "json", token);
        return attachment(result.content, result.type, result.filename);
      }
    }
    if (parts[0] === "escrows" && parts.length === 2) {
      supportedMethod(request, ["GET"]);
      return json({ escrow: await getEscrow(parts[1], token) });
    }
    if (parts[0] === "escrows" && parts.length === 3) {
      supportedMethod(request, ["POST"]);
      if (parts[2] === "funding") return json({ escrow: await recordFunding(parts[1], value, token) });
      if (parts[2] === "release-request") return json({ escrow: await recordReleaseRequest(parts[1], value, token) });
      if (parts[2] === "challenge") return json({ escrow: await recordChallengeTransaction(parts[1], value, token) });
      if (parts[2] === "finalize") return json({ escrow: await recordFinalization(parts[1], value, token) });
      if (parts[2] === "resolve-challenge") throw new PilotError(410, "This legacy escrow has no independent reviewer assignment in Vector.");
    }
    if (parts[0] === "submissions" && (parts.length === 2 || (parts.length === 3 && parts[2] === "evidence"))) {
      supportedMethod(request, ["GET"]);
      const submission = await submissionResult(parts[1], token);
      if (parts[2] === "evidence") {
        if (!submission.evidence) throw new PilotError(409, "Evidence is pending.");
        return json({ evidence: submission.evidence });
      }
      return json({ submission });
    }
    if (parts[0] === "submissions" && parts.length === 3) {
      const id = parts[1];
      if (parts[2] === "artifact") {
        supportedMethod(request, ["GET"]);
        const result = await submissionArtifact(id, token);
        return attachment(result.patch, "text/x-diff; charset=utf-8", result.filename);
      }
       if (["verify", "report", "review", "challenge"].includes(parts[2])) {
         supportedMethod(request, ["POST"]);
         if (parts[2] === "verify") { empty(value); return json({ submission: await verifySubmission(id, token) }); }
         if (parts[2] === "report") return json({ submission: await recordReport(id, value, token) });
         if (parts[2] === "challenge") return json({ challenge: await openChallenge(id, value, token) }, 201);
         return json({ submission: await reviewSubmission(id, value, token) });
       }
     }
    if (parts[0] === "challenges" && parts.length === 3 && parts[2] === "resolve") {
      supportedMethod(request, ["POST"]);
      throw new PilotError(410, "This legacy case has no independent reviewer assignment in Vector.");
    }
    throw new PilotError(404, "Endpoint not found.");
  } catch (error) {
    const known = expected(error, "account API", new PilotError(500, "The request could not be completed. Please try again."));
    return json({ error: known.message, code: errorCode(known), ...(known.fields ? { fields: known.fields } : {}) }, known.status, known.retryAfter ? { "retry-after": String(known.retryAfter) } : {});
  }
}
