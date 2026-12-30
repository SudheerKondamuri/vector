import { Readable } from "node:stream";
import { accessToken, clientAddress, publicBrowsing, requireSameOrigin } from "../platform/request.ts";
import { errorCode, PilotError, storageRetry } from "../platform/errors.ts";
import { known } from "../platform/report.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { EXTERNAL_CREDENTIAL } from "../marketplace-access.ts";
import { parseStrictJson } from "../platform/canonical.ts";
import { MAX_INPUT_BYTES } from "./types.ts";
import { draftInput, inputMetadata, validateInputContent } from "./validation.ts";
import { getSetupCheck, requestSetupCheck } from "./setup.ts";
import { abandonCommitment, addInput, commitDraft, copyTask, createDraft, deleteDraft, downloadInput, downloadManifest, getTask, listTasks, removeInput, transaction, updateDraft } from "./service.ts";
import { discover, discoveryQuery, discoverTask, fundingStatus, participationHistory, participationInput, planFunding, releaseSlot, extendSlot, reserveSlot } from "./marketplace.ts";
import { acceptAppointment, declineAppointment, readAppointment, reviewerAppointments } from "./appointments.ts";
import { cancelWalletChange, linkWallet, replaceWallet, walletAddress, walletChallenge, walletStatus } from "./wallet.ts";
import { decideProposal, listProposals, sendProposal, withdrawProposal } from "./proposals.ts";
import { artifactChanges, artifactRepository, inspectSubmission, readArtifact, requestChanges, sponsorAssessment, submitArtifacts, taskSubmissions } from "./submissions.ts";
import { correctVerification, counterDispute, finalizeResolution, independentAssessment, nominateWinner, openDispute, reviewView, ruleOnDispute } from "./review.ts";
import { announcementPlan, fallbackPlan, releasePlan, settlementPlan, reconcileSettlement, settlementStatus } from "./settlement.ts";
import { admit, withAdmission, type RateClass } from "./admission.ts";
import { retryVerification } from "./verification.ts";
import { listNotifications, markNotificationsRead } from "./notifications.ts";
import { inbox } from "./inbox.ts";
import { operations } from "./operations.ts";
import { browseCapabilities, browseTask, browseTasks, capabilities } from "./browse.ts";
import { appendPart, beginUpload, cancelUpload, completeUpload, readUpload } from "../storage/uploads.ts";
import { PART_BYTES } from "../storage/store.ts";
import { startFollowUp } from "../work/follow-up.ts";
import { acceptedWork } from "../work/library.ts";
import { ledger, ledgerQuery } from "./ledger.ts";
import { attachMaterial, createSnapshot, detachMaterial, readMaterial, repositoryTree, taskMaterials, type MaterialRead } from "../work/materials.ts";

const prefix = "/api/marketplace/v2/";
const headers = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  vary: "Cookie, Authorization",
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const json = (value: unknown, status = 200, extra: Record<string, string> = {}) => Response.json(value, { status, headers: { ...headers, ...extra } });

/** The longest pause within a request's body. A connection that broke off without a word must not keep what its request holds. */
const PAUSE_SECONDS = 20;

/** The request's body, refused as soon as it is larger than `limit`. */
export async function boundedBody(request: Request, limit: number) {
  const length = request.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) throw new PilotError(413, "Request exceeds the byte limit.");
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunk = () => new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PilotError(408, "The rest of the request did not arrive. Send it again.", undefined, 1, "request-stalled")), PAUSE_SECONDS * 1000);
    reader.read().then(resolve, reject).finally(() => clearTimeout(timer));
  });
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (let next = await chunk(); !next.done; next = await chunk()) {
      size += next.value.byteLength;
      if (size > limit) throw new PilotError(413, "Request exceeds the byte limit.");
      chunks.push(next.value);
    }
    return Buffer.concat(chunks, size);
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally { reader.releaseLock(); }
}

async function jsonBody(request: Request, limit = 256 * 1024) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new PilotError(415, "Send application/json.");
  const data = await boundedBody(request, limit);
  try { return object(parseStrictJson(new TextDecoder("utf-8", { fatal: true }).decode(data))); }
  catch { throw new PilotError(400, "Provide a valid, unambiguous UTF-8 JSON object."); }
}

function revision(request: Request) {
  const value = /^"([1-9]\d{0,9})"$/.exec(request.headers.get("if-match") ?? "");
  if (!value || Number(value[1]) > 2147483647) throw new PilotError(428, "Send the current draft revision in If-Match.");
  return Number(value[1]);
}

function download(content: Buffer, filename: string, type: string, hash?: string) {
  return new Response(new Uint8Array(content), {
    headers: { ...headers, "content-type": type, "content-disposition": `attachment; filename="${filename}"`,
      ...(hash ? { "x-vector-manifest-sha256": hash } : {}) },
  });
}

/** Streams a stored file as a download. Never rendered in place: previews are built by the client from text. */
async function stream(request: Request, find: (options: { path?: string; from?: number }) => Promise<MaterialRead>) {
  const params = new URL(request.url).searchParams;
  for (const key of params.keys()) if (key !== "path" || params.getAll(key).length > 1) throw new PilotError(400, "Unknown or repeated parameter.");
  const raw = request.headers.get("range");
  const from = raw === null ? undefined : /^bytes=(\d{1,15})-$/.exec(raw)?.[1];
  if (raw !== null && from === undefined) throw new PilotError(416, "Only a range from a position to the end (bytes=N-) is supported.");
  const file = await find({ path: params.get("path") ?? undefined, from: from === undefined ? undefined : Number(from) });
  let content;
  try { content = await file.open(); } catch (error) {
    throw known(error, "file storage", storageRetry());
  }
  return new Response(Readable.toWeb(content) as unknown as ReadableStream, { status: from === undefined ? 200 : 206, headers: { ...headers, "content-type": "application/octet-stream",
    "content-security-policy": "sandbox; default-src 'none'", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16)}`)}`,
    "content-length": String(file.end - file.start + 1), "accept-ranges": "bytes", "x-vector-sha256": file.sha256, ...(from === undefined ? {} : { "content-range": `bytes ${file.start}-${file.end}/${file.sizeBytes}` }) } });
}

export async function handleCompetitiveRequest(request: Request) {
  try {
    const token = accessToken(request);
    const visit = visitorRoute(request);
    if (!token) {
      if (visit) return await visit();
      throw new PilotError(401, "Sign in to continue.");
    }
    const external = EXTERNAL_CREDENTIAL.test(token);
    if (request.method !== "GET" && !external) requireSameOrigin(request);
    const path = new URL(request.url).pathname;
    if (!path.startsWith(prefix)) throw new PilotError(404, "Competitive route not found.");
    // Every authenticated request is charged to its account before any body is read or any chain call is made.
    const rate: RateClass = request.method !== "GET" ? "write" : path.replace(/\/$/, "") === `${prefix}discovery` ? "discovery" : "read";
    const admission = await admit(token, rate);
    // A browser whose session has ended reads like anybody else. A credential that is not valid is always refused.
    if (visit && !external && !admission.principal) return await visit();
    return await withAdmission(admission, () => route(request, token, external, path));
  } catch (error) {
    return failure(error);
  }
}

/** What may be read without an account, where the deployment allows it: open tasks, and which checks are available. */
function visitorRoute(request: Request): (() => Promise<Response>) | null {
  const { pathname, searchParams } = new URL(request.url);
  if (request.method !== "GET" || !pathname.startsWith(prefix) || !publicBrowsing()) return null;
  const [resource, id, ...rest] = pathname.slice(prefix.length).replace(/\/$/, "").split("/");
  if (rest.length) return null;
  const source = clientAddress(request);
  if (resource === "capabilities" && id === undefined) return async () => json(await browseCapabilities(source));
  if (resource !== "discovery") return null;
  if (id === undefined) return async () => json(await browseTasks(source, discoveryQuery(searchParams)));
  return uuid.test(id) ? async () => json(await browseTask(source, id)) : null;
}

function failure(cause: unknown) {
  const error = known(cause, "API", new PilotError(500, "The request could not be completed."));
  return json({ error: error.message, code: errorCode(error), ...(error.fields ? { fields: error.fields } : {}), ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}) },
    error.status, error.retryAfter ? { "retry-after": String(error.retryAfter) } : {});
}

async function route(request: Request, token: string, external: boolean, path: string) {
  try {
    const segments = path.slice(prefix.length).replace(/\/$/, "").split("/");
    if (segments.some(segment => !segment)) throw new PilotError(404, "Competitive route not found.");
    const [resource, id, action, inputId, ...extra] = segments;
    if (extra.length) throw new PilotError(404, "Competitive route not found.");
    const method = request.method;
    if (resource === "discovery") {
      if (!id && method === "GET") return json(await discover(token, discoveryQuery(new URL(request.url).searchParams)));
      if (!id || !uuid.test(id)) throw new PilotError(404, "Competitive task not found.");
      if (!action && method === "GET") return json(await discoverTask(id, token, !external));
      if (!inputId && action === "reserve" && method === "POST") {
        const body = await jsonBody(request);
        onlyKeys(body, ["manifestHash"]);
        return json(await reserveSlot(id, token, body.manifestHash));
      }
      if (!inputId && action === "release" && method === "POST") {
        onlyKeys(await jsonBody(request), []);
        return json(await releaseSlot(id, token));
      }
      if (!inputId && action === "extend" && method === "POST") {
        onlyKeys(await jsonBody(request), []);
        return json(await extendSlot(id, token));
      }
      if (!inputId && action === "proposal" && method === "POST") return json(await sendProposal(id, token, await jsonBody(request)), 201);
      if (!inputId && action === "proposal" && method === "DELETE") return json(await withdrawProposal(id, token));
      if (!inputId && action === "submissions" && method === "POST") {
        const result = await submitArtifacts(id, token, await jsonBody(request, 6 * 1024 * 1024));
        return json(result, result.created ? 201 : 200);
      }
      if (method === "GET" && ((!inputId && action === "manifest") || (action === "inputs" && inputId && uuid.test(inputId)))) {
        const { file } = await participationInput(id, token, inputId, !external);
        return download(file.content, file.name, inputId ? "application/octet-stream" : "application/json; charset=utf-8", inputId ? undefined : file.digest);
      }
      throw new PilotError(404, "Competitive route not found.");
    }
    // Authenticated like every other route: an unknown or revoked token is refused.
    if (resource === "capabilities" && !id && method === "GET") return json(await transaction(token, async () => capabilities(), "tasks:read"));
    if (resource === "inbox" && !id && method === "GET") return json(await inbox(token, !external, !external && new URL(request.url).searchParams.get("lines") === "1"));
    if (resource === "accepted-work" && !id && method === "GET") return json(await acceptedWork(token, !external));
    if (resource === "operations" && !id && method === "GET") return json(await operations(token));
    if (resource === "notifications" && !action) {
      if (!id && method === "GET") return json(await listNotifications(token, new URL(request.url).searchParams.get("unread") === "true"));
      if (id === "read" && method === "POST") return json(await markNotificationsRead(token, await jsonBody(request)));
    }
    if (resource === "submissions" && id && uuid.test(id) && action === "retry" && !inputId && method === "POST") {
      return json(await retryVerification(id, token, !external, await jsonBody(request)), 202);
    }
    if (resource === "submissions" && id && uuid.test(id) && method === "GET") {
      if (!action || (action === "evidence" && !inputId)) return json(await inspectSubmission(id, token, !external, action === "evidence"));
      if (action === "artifacts" && inputId) {
        if (new URL(request.url).search === "?view=repository") {
          const { sha256: tree, ...file } = await artifactRepository(id, inputId, token, !external);
          const response = await stream(new Request(new URL(request.url).origin, { signal: request.signal }), async () => ({ ...file, sha256: tree }));
          // Not one stored object: it is identified by its tree digest and cannot be resumed.
          for (const name of ["x-vector-sha256", "accept-ranges"]) response.headers.delete(name);
          response.headers.set("x-vector-tree", tree);
          return response;
        }
        if (new URL(request.url).search === "?view=changes") return json(await artifactChanges(id, inputId, token, !external));
        return await stream(request, options => readArtifact(id, inputId, token, !external, options));
      }
    }
    if (resource === "uploads" && !inputId) {
      if (!id && method === "POST") {
        const body = await jsonBody(request);
        onlyKeys(body, ["sizeBytes", "sha256"]);
        return json(await beginUpload(token, body), 201);
      }
      if (id && uuid.test(id)) {
        if (!action && method === "GET") return json(await readUpload(id, token));
        if (!action && method === "DELETE") return json(await cancelUpload(id, token));
        if (!action && method === "PATCH") {
          if (request.headers.get("content-type") !== "application/octet-stream") throw new PilotError(415, "Send the part as application/octet-stream.");
          const offset = request.headers.get("upload-offset") ?? "";
          if (!/^\d{1,15}$/.test(offset)) throw new PilotError(400, "Send the part's position in Upload-Offset.");
          return json(await appendPart(id, token, Number(offset), () => boundedBody(request, PART_BYTES)));
        }
        if (action === "complete" && method === "POST") {
          onlyKeys(await jsonBody(request), []);
          return json(await completeUpload(id, token));
        }
      }
      throw new PilotError(404, "Competitive route not found.");
    }
    if (resource === "snapshots" && !id && method === "POST") return json(await createSnapshot(token, await jsonBody(request)), 201);
    if (resource === "materials" && id && uuid.test(id) && method === "GET") {
      if (!action) return json(await taskMaterials(id, token, !external));
      if (uuid.test(action) && inputId === "tree") return json(await repositoryTree(id, action, token, !external));
      if (uuid.test(action) && !inputId) return await stream(request, options => readMaterial(id, action, token, !external, options));
    }
    if (resource === "participation" && !id && method === "GET") return json(await participationHistory(token));
    if (resource === "settlements" && !id && method === "GET") return json(await ledger(token, !external, ledgerQuery(new URL(request.url).searchParams)));
    if (resource === "settlements" && id && uuid.test(id) && !inputId) {
      if (!action && method === "GET") return json(await settlementStatus(id, token, !external));
      if (action === "reconcile" && method === "POST") return json(await reconcileSettlement(id, token, !external));
      if (action === "fallback" && method === "POST") return json(await fallbackPlan(id, token, !external));
      if (action === "plan" && method === "POST") {
        if (external) throw new PilotError(403, "Settlement signing requires a human reviewer session.");
        return json(await settlementPlan(id, token, await jsonBody(request)));
      }
      if ((action === "announce" || action === "release") && method === "POST") {
        if (external) throw new PilotError(403, "Only the sponsor can sign this, in a browser session.");
        return json(await (action === "announce" ? announcementPlan : releasePlan)(id, token, await jsonBody(request)));
      }
    }
    if (resource === "reviews" && id && uuid.test(id) && !inputId) {
      if (!action && method === "GET") return json(await reviewView(id, token, !external));
      if (action === "history" && method === "GET") {
        const review = await reviewView(id, token, !external, true);
        const settlement = await settlementStatus(id, token, !external);
        return json({ taskId: id, complete: true, review, settlement });
      }
      if (action === "challenge" && method === "POST") return json(await openDispute(id, token, await jsonBody(request)), 201);
      if (external) throw new PilotError(403, "Review decisions require a human session.");
      if (method === "POST") {
        if (action === "nominate") return json(await nominateWinner(id, token, await jsonBody(request)));
        if (action === "counter") return json(await counterDispute(id, token, await jsonBody(request)));
        if (action === "assessment") return json(await independentAssessment(id, token, await jsonBody(request)));
        if (action === "rule") return json(await ruleOnDispute(id, token, await jsonBody(request)));
        if (action === "corrections") return json(await correctVerification(id, token, await jsonBody(request)));
        if (action === "finalize") return json(await finalizeResolution(id, token, await jsonBody(request)));
      }
    }
    if (external) throw new PilotError(403, "This competitive action requires a human session.");
    if (resource === "wallet" && !action) {
      if (!id && method === "GET") return json(await walletStatus(token));
      if (id === "challenge" && method === "POST") {
        const body = await jsonBody(request);
        onlyKeys(body, ["address"]);
        return json(await walletChallenge(token, walletAddress(body.address), new URL(request.url).origin));
      }
      if (id === "link" && method === "POST") {
        const body = await jsonBody(request);
        onlyKeys(body, ["signature"]);
        return json(await linkWallet(token, body.signature));
      }
      if (id === "replace" && method === "POST") {
        const body = await jsonBody(request);
        onlyKeys(body, ["signature", "currentSignature", "password"]);
        return json(await replaceWallet(token, body, clientAddress(request)));
      }
      if (id === "cancel" && method === "POST") {
        onlyKeys(await jsonBody(request), []);
        return json(await cancelWalletChange(token));
      }
    }
    if (resource === "appointments" && !action) {
      if (!id && method === "GET") return json(await reviewerAppointments(token));
      if (id && uuid.test(id)) {
        if (method === "GET") return json(await readAppointment(id, token));
        if (method === "POST") {
          const body = await jsonBody(request);
          onlyKeys(body, ["manifestHash"]);
          return json(await acceptAppointment(id, token, body.manifestHash));
        }
      }
    }
    if (resource === "appointments" && id && uuid.test(id) && action === "decline" && !inputId && method === "POST") {
      const body = await jsonBody(request);
      onlyKeys(body, ["reason"]);
      return json(await declineAppointment(id, token, body.reason));
    }
    if (resource !== "tasks" || (id && !uuid.test(id))) throw new PilotError(404, "Competitive route not found.");
    if (!id) {
      if (method === "GET") return json(await listTasks(token));
      if (method === "POST") return json({ task: await createDraft(draftInput(await jsonBody(request)), token) }, 201);
    } else if (!action) {
      if (method === "GET") return json({ task: await getTask(id, token) });
      if (method === "PATCH") return json({ task: await updateDraft(id, revision(request), draftInput(await jsonBody(request)), token) });
      if (method === "DELETE") return json(await deleteDraft(id, revision(request), token));
    } else if (action === "manifest" && !inputId && method === "GET") {
      const manifest = await downloadManifest(id, token);
      return download(manifest.content, `vector-manifest-${id}.json`, "application/json; charset=utf-8", manifest.digest);
    } else if (action === "funding" && !inputId) {
      if (method === "GET") return json(await fundingStatus(id, token));
      if (method === "POST") {
        onlyKeys(await jsonBody(request), []);
        return json(await planFunding(id, token));
      }
    } else if (action === "submissions" && !inputId && method === "GET") {
      return json(await taskSubmissions(id, token));
    } else if (action === "assessments" && !inputId && method === "POST") {
      return json(await sponsorAssessment(id, token, await jsonBody(request)));
    } else if (action === "proposals" && !inputId && (method === "GET" || method === "POST")) {
      return json(method === "GET" ? await listProposals(id, token) : await decideProposal(id, token, await jsonBody(request)));
    } else if (action === "change-requests" && !inputId && method === "POST") {
      return json(await requestChanges(id, token, await jsonBody(request)), 201);
    } else if (action === "follow-up" && !inputId && method === "POST") {
      onlyKeys(await jsonBody(request), []);
      return json({ task: await getTask(await startFollowUp(id, token), token) }, 201);
    } else if (action === "copy" && !inputId && method === "POST") {
      onlyKeys(await jsonBody(request), []);
      return json({ task: await copyTask(id, token) }, 201);
    } else if (action === "setup-check" && !inputId && (method === "GET" || method === "POST")) {
      if (method === "GET") return json({ setup: await getSetupCheck(id, token) });
      onlyKeys(await jsonBody(request), []);
      return json({ setup: await requestSetupCheck(id, revision(request), token) }, 202);
    } else if (!inputId && method === "POST" && ["commit", "abandon"].includes(action)) {
      onlyKeys(await jsonBody(request), []);
      const task = action === "commit" ? await commitDraft(id, revision(request), token) : await abandonCommitment(id, token);
      return json({ task });
    } else if (action === "materials") {
      if (!inputId && method === "POST") {
        await attachMaterial(id, revision(request), await jsonBody(request), token);
        return json({ task: await getTask(id, token) }, 201);
      }
      if (inputId && uuid.test(inputId) && method === "DELETE") {
        await detachMaterial(id, inputId, revision(request), token);
        return json({ task: await getTask(id, token) });
      }
    } else if (action === "inputs") {
      if (!inputId && method === "POST") {
        const match = revision(request);
        if (request.headers.get("content-type") !== "application/octet-stream") throw new PilotError(415, "Send attachment bytes as application/octet-stream.");
        const metadata = inputMetadata(request.headers.get("x-vector-input-name"), request.headers.get("x-vector-input-format"), request.headers.get("x-vector-input-visibility"));
        await getTask(id, token);
        const content = await boundedBody(request, MAX_INPUT_BYTES);
        validateInputContent(content, metadata.format);
        return json({ task: await addInput(id, match, metadata, content, token) }, 201);
      }
      if (inputId && uuid.test(inputId)) {
        if (method === "DELETE") return json({ task: await removeInput(id, inputId, revision(request), token) });
        if (method === "GET") {
          const input = await downloadInput(id, inputId, token);
          return download(input.content, input.name, "application/octet-stream");
        }
      }
    }
    throw new PilotError(404, "Competitive route not found.");
  } catch (error) {
    return failure(error);
  }
}
