import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { PoolClient } from "pg";
import { hasReviewerGrant, type Directory } from "./identity.ts";
import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { canonicalJson, sha256 } from "../platform/canonical.ts";
import { chainTimes, type MarketTask } from "./funding.ts";
import { artifactText, decodeArtifact } from "./evaluation.ts";
import { activeReservation, marketSnapshot, marketTask, participantConflict, requireOpen } from "./marketplace.ts";
import { chainTransaction, transaction } from "./service.ts";
import { verificationState } from "./verification.ts";
import { inputsFor } from "../verification/engine.ts";
import type { ArtifactFormat } from "./types.ts";
import { entryState, type EntryState } from "./revisions.ts";
import { notify } from "./notifications.ts";
import { baseTree, changedFiles, deliverySource, inspectChange, isLarge, resultArchive, storeLarge, type LargeArtifact } from "../work/deliver.ts";
import type { ChangeSummary } from "../work/changes.ts";
import { FILES_PREFIX } from "../work/changes.ts";
import type { MaterialRead } from "../work/materials.ts";
import type { Material } from "../work/records.ts";
import { objectStore } from "../storage/store.ts";
import { completedUpload } from "../storage/uploads.ts";

export type Submission = { id: string; taskId: string; operatorId: string; revision: number; bundleHash: string; createdAt: Date; payoutAddress: string };
export const submissionColumns = `s.id, s.task_id AS "taskId", s.operator_id AS "operatorId", s.revision, s.bundle_hash AS "bundleHash",
  s.created_at AS "createdAt", r.payout_address AS "payoutAddress"`;
export const submissionTables = `vector_competitive_submissions s JOIN vector_competitive_reservations r ON r.id = s.reservation_id`;
/** Only each participant's latest submission (lib/competitive/revisions.ts). */
export const entryTables = `vector_competitive_entries s JOIN vector_competitive_reservations r ON r.id = s.reservation_id`;
const missing = () => new PilotError(404, "Submission not found.");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const filename = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * Checks the uploads named in a submission before its locking transaction: ownership, a reservation, and for a change set
 * that it applies to the task's repository. Reading an archive takes time, so no database connection is held meanwhile.
 */
async function inspectUploads(taskId: string, token: string, value: unknown): Promise<LargeArtifact[]> {
  const bundle = object(value);
  const named = (Array.isArray(bundle.artifacts) ? bundle.artifacts : []).filter(item => item && typeof item === "object" && "uploadId" in item) as Record<string, unknown>[];
  if (!named.length) return [];
  if (named.length > 20) throw new PilotError(400, "Include every committed deliverable once.");
  const prepared = await transaction(token, async (client, actor) => {
    const task = await marketSnapshot(client, taskId);
    if (!(await activeReservation(client, taskId, actor.id))) throw new PilotError(409, "Reserve an active submission slot first.");
    const items: LargeArtifact[] = [];
    for (const raw of named) {
      onlyKeys(raw, ["name", "uploadId", "source"]);
      const declared = task.draft.deliverables!.find(item => item.name === raw.name);
      if (!declared || !isLarge(declared.format)) throw new PilotError(400, "An upload can deliver only a repository change set or a file deliverable.");
      const source = deliverySource(raw.source);
      if (source && declared.format !== "change-set") throw new PilotError(400, "Only repository changes have a source commit.");
      items.push({ name: declared.name, format: declared.format, uploadId: raw.uploadId as string, ...(await completedUpload(client, raw.uploadId, actor.id)), source });
    }
    return { items, base: items.some(item => item.format === "change-set") ? await baseTree(client, taskId) : null };
  }, "submissions:write");
  for (const item of prepared.items) if (item.format === "change-set") Object.assign(item, await inspectChange(item.sha256, prepared.base!));
  return prepared.items;
}

function uploadFiles(task: MarketTask, value: unknown, uploads: LargeArtifact[]) {
  const bundle = object(value);
  onlyKeys(bundle, ["manifestHash", "artifacts", "replaces"]);
  if (bundle.replaces !== undefined && (typeof bundle.replaces !== "string" || !uuid.test(bundle.replaces))) throw new PilotError(400, "\"replaces\" must be the ID of your current submission.");
  if (bundle.manifestHash !== task.digest) throw new PilotError(409, "Accept the current manifest hash before submitting.");
  const expected = task.draft.deliverables!;
  if (!Array.isArray(bundle.artifacts) || bundle.artifacts.length !== expected.length) throw new PilotError(400, "Include every committed deliverable once.");
  let size = 0;
  const unique = new Set<string>();
  const files = bundle.artifacts.map(item => {
    const raw = object(item);
    if ("uploadId" in raw) onlyKeys(raw, ["name", "uploadId", "source"]); else onlyKeys(raw, ["name", "base64"]);
    const declared = expected.find(requirement => requirement.name === raw.name);
    if (!declared || unique.has(declared.name)) throw new PilotError(400, "Each file must match a distinct deliverable name.");
    unique.add(declared.name);
    if (isLarge(declared.format)) {
      const large = uploads.find(upload => upload.name === declared.name);
      if (!large) throw new PilotError(400, `Deliver ${declared.name} as an upload.`);
      return { ...declared, content: null, large, sha256: large.sha256 };
    }
    let content: Buffer;
    try { content = decodeArtifact(raw.base64); artifactText(content); }
    catch { throw new PilotError(400, "Submit bounded UTF-8 files using canonical Base64."); }
    size += content.length;
    if (size > 4 * 1048576) throw new PilotError(413, "Submissions may contain up to 4 MiB of files.");
    return { ...declared, content, large: null, sha256: sha256(content) };
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const bundleHash = sha256(canonicalJson(files.map(({ name, format, sha256 }) => ({ name, format, sha256 }))));
  return { files, bundleHash };
}

/** Replacing work is explicit: the request names the submission that it replaces, so a second sender cannot do it unknowingly. */
async function requireReplacement(client: PoolClient, taskId: string, entry: EntryState, replaces: unknown, bundleHash: string) {
  if (replaces === undefined) {
    throw new PilotError(409, `You already submitted. ${entry.message}${entry.canRevise ? ` To do that, send its ID (${entry.submissionId}) as "replaces".` : ""}`, undefined, undefined, entry.canRevise ? "replaces-required" : `revision-${entry.reason}`);
  }
  if (replaces !== entry.submissionId) throw new PilotError(409, `Your current submission is ${entry.submissionId} (number ${entry.revision}). Name that one to replace it.`, undefined, undefined, "submission-superseded");
  if (!entry.canRevise) throw new PilotError(409, entry.message, undefined, undefined, `revision-${entry.reason}`);
  const { rows: [same] } = await client.query<{ revision: number }>("SELECT revision FROM vector_competitive_submissions WHERE task_id = $1 AND reservation_id = (SELECT reservation_id FROM vector_competitive_submissions WHERE id = $2) AND bundle_hash = $3",
    [taskId, entry.submissionId, bundleHash]);
  if (same) throw new PilotError(409, `This is the same work as your submission ${same.revision}.`, undefined, undefined, "revision-unchanged");
}

export async function submitArtifacts(taskId: string, token: string, value: unknown) {
  const uploads = await inspectUploads(taskId, token, value);
  return chainTransaction(token, { scope: "submissions:write", taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    if (participantConflict(task, actor.id)) throw new PilotError(403, "Appointed reviewers and sponsors cannot submit to this task.");
    const { files, bundleHash } = uploadFiles(task, value, uploads);
    const { replaces } = object(value);
    const entry = await entryState(client, task, actor.id);
    if (entry?.bundleHash === bundleHash) return { submission: await submissionById(client, entry.submissionId), created: false };
    if (entry?.maxRevisions === 1) throw new PilotError(409, "You already submitted a different immutable artifact bundle.");
    await requireOpen(client, task, chain);
    if (entry) await requireReplacement(client, taskId, entry, replaces, bundleHash);
    else if (replaces !== undefined) throw new PilotError(409, "You have no submission to replace.");
    const reservation = await activeReservation(client, taskId, actor.id);
    if (!reservation || (!entry && reservation.state !== "active")) throw new PilotError(409, "Reserve an active submission slot first.");
    const id = randomUUID();
    await client.query(`INSERT INTO vector_competitive_submissions (id, task_id, reservation_id, operator_id, bundle_hash, revision, agent)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, taskId, reservation.id, actor.id, bundleHash, (entry?.revision ?? 0) + 1, actor.agent ?? null]);
    for (const file of files) {
      if (file.large) await storeLarge(client, id, actor.id, file.large);
      else await client.query("INSERT INTO vector_competitive_artifacts (submission_id,name,format,content) VALUES ($1,$2,$3,$4)", [id, file.name, file.format, file.content]);
    }
    await client.query("INSERT INTO vector_competitive_jobs (submission_id) VALUES ($1)", [id]);
    const { rows: [submission] } = await client.query<Submission>(`SELECT ${submissionColumns} FROM ${submissionTables} WHERE s.id = $1`, [id]);
    return { submission, created: true };
  });
}

export async function submissionById(client: PoolClient, id: string) {
  const { rows: [item] } = await client.query<Submission>(`SELECT ${submissionColumns} FROM ${submissionTables} WHERE s.id = $1`, [id]);
  if (!item) throw missing();
  return item;
}

/** For everything that decides about a submission: only a participant's latest one can still be decided about. */
export async function currentSubmission(client: PoolClient, id: string, taskId: string) {
  const item = await submissionById(client, id);
  if (item.taskId !== taskId) throw missing();
  if (!(await client.query("SELECT FROM vector_competitive_entries WHERE id = $1", [id])).rowCount) throw new PilotError(409, "The participant has replaced this submission. Use the latest one.", undefined, undefined, "submission-superseded");
  return item;
}

export async function appointedReviewer(client: PoolClient, task: MarketTask, accounts: Directory, actor: string) {
  if (task.ownerId === actor || !hasReviewerGrant(accounts, actor) || ![task.draft.primaryReviewerId, task.draft.backupReviewerId].includes(actor)) return false;
  const grant = await client.query("SELECT FROM vector_competitive_appointments WHERE task_id = $1 AND user_id = $2", [task.id, actor]);
  return Boolean(grant.rowCount);
}

/** The submission, and whether access was granted as its sponsor or an appointed reviewer (privileged) rather than its participant. */
async function access(client: PoolClient, id: string, actor: string, accounts: Directory, human: boolean) {
  const submission = await submissionById(client, id);
  if (submission.operatorId === actor) return { submission, privileged: false };
  if (!human) throw missing();
  const task = await marketSnapshot(client, submission.taskId);
  if (task.ownerId === actor || await appointedReviewer(client, task, accounts, actor)) return { submission, privileged: true };
  throw missing();
}

async function authorize(client: PoolClient, id: string, actor: string, accounts: Directory, human: boolean) {
  return (await access(client, id, actor, accounts, human)).submission;
}

export async function evidenceData(client: PoolClient, id: string) {
  const verification = await verificationState(client, id);
  const job = verification && { status: verification.status, attempt: verification.attempt };
  const { rows } = await client.query<{ content: Buffer; digest: string }>(`SELECT content, digest FROM vector_competitive_evidence
    WHERE submission_id = $1 ORDER BY attempt DESC`, [id]);
  const { rows: assessments } = await client.query(`SELECT criterion, actor_id AS "actorId", outcome, reason, created_at AS "createdAt"
    FROM vector_competitive_assessments WHERE submission_id = $1 ORDER BY criterion`, [id]);
  const { rows: reviewerAssessments } = await client.query(`SELECT criterion, actor_id AS "actorId", outcome, reason, created_at AS "createdAt"
    FROM vector_competitive_reviewer_assessments WHERE submission_id = $1 ORDER BY criterion`, [id]);
  // Receipts are served exactly as hashed (plus their digest) so that `evidence replay-competitive` can verify them.
  // Which receipt is current is reported separately in `verification.currentEvidence`.
  const receipts = rows.map(row => ({ ...JSON.parse(row.content.toString("utf8")), evidenceHash: row.digest }));
  return { job, verification, receipts, assessments, reviewerAssessments };
}

/** The other submissions of the same participant, and what the sponsor asked to change in this one. */
async function history(client: PoolClient, submission: Submission) {
  const { rows: revisions } = await client.query<{ id: string; revision: number; createdAt: Date }>(`SELECT id, revision, created_at AS "createdAt" FROM vector_competitive_submissions
    WHERE task_id = $1 AND operator_id = $2 ORDER BY revision`, [submission.taskId, submission.operatorId]);
  const { rows: [changeRequest] } = await client.query(`SELECT message, criteria, created_at AS "createdAt" FROM vector_change_requests WHERE submission_id = $1`, [submission.id]);
  return { revisions, supersededBy: revisions.find(item => item.revision === submission.revision + 1)?.id ?? null, changeRequest: changeRequest ?? null };
}

export function inspectSubmission(id: string, token: string, human: boolean, replay = false) {
  return transaction(token, async (client, actor, accounts) => {
    // Privilege is granted only by positive membership (sponsor or appointed reviewer), never by exclusion.
    const { submission, privileged } = await access(client, id, actor.id, accounts, human);
    const { rows } = await client.query(`SELECT name, format, digest AS sha256, coalesce(object_bytes, octet_length(content))::float8 AS "sizeBytes", change, source
      ${replay ? ", replace(encode(content, 'base64'), E'\\n', '') AS base64" : ""}
      FROM vector_competitive_artifacts WHERE submission_id = $1 ORDER BY name COLLATE "C"`, [id]);
    const artifacts = rows.map(row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)));
    const evidence = await evidenceData(client, id);
    const { rows: [{ agent }] } = await client.query<{ agent: string | null }>("SELECT agent FROM vector_competitive_submissions WHERE id = $1", [id]);
    const { rows: [manifest] } = await client.query<{ content: Buffer; digest: string }>("SELECT content, digest FROM vector_competitive_manifests WHERE task_id = $1", [submission.taskId]);
    const committed = JSON.parse(manifest.content.toString("utf8"));
    // The participant never receives hidden evaluation material or the restricted diagnostics of criteria that used it;
    // the sponsor and appointed reviewers receive both.
    const hiddenNames = new Set<string>((committed.inputs as { name: string; visibility?: string }[]).filter(item => item.visibility === "hidden").map(item => item.name));
    // Replay bundles carry the committed inputs that the criteria depend on, so evidence is reproducible offline.
    const inputs = replay ? (await client.query<{ name: string }>(`SELECT name, format, digest AS sha256, replace(encode(content, 'base64'), E'\\n', '') AS base64
      FROM vector_competitive_inputs WHERE task_id = $1 AND name = ANY($2) ORDER BY name COLLATE "C"`, [submission.taskId, inputsFor(committed.criteria)])).rows
      .filter(row => privileged || !hiddenNames.has(row.name)) : undefined;
    // Salts of schema-4 hidden material open its commitments; only those who may hold the hidden bytes receive them.
    const hiddenSalts = replay && privileged && hiddenNames.size ? (await client.query<{ name: string; salt: string }>(`SELECT i.name, encode(h.salt, 'hex') AS salt
      FROM vector_competitive_hidden_salts h JOIN vector_competitive_inputs i ON i.id = h.input_id WHERE i.task_id = $1 ORDER BY i.name COLLATE "C"`,
      [submission.taskId])).rows : [];
    const restricted = privileged ? (await client.query<{ attempt: number; content: Buffer; digest: string }>(`SELECT attempt, content, digest
      FROM vector_competitive_restricted_evidence WHERE submission_id = $1 ORDER BY attempt DESC`, [id])).rows
      .map(row => ({ attempt: row.attempt, digest: row.digest, ...JSON.parse(row.content.toString("utf8")) })) : [];
    const origin = (committed.materials as Material[] | undefined)?.find(item => item.repository)?.repository?.source;
    const startedFrom = artifacts.some(item => item.change) && origin && "commit" in origin ? origin.commit : null;
    // Only its own operator learns which of their agents delivered it.
    return { submission, ...(agent && submission.operatorId === actor.id ? { agent } : {}), artifacts, ...(startedFrom ? { startedFrom } : {}), ...(await history(client, submission)), ...evidence, manifestHash: manifest.digest, ...(privileged && restricted.length ? { restricted } : {}),
      ...(replay ? { manifest: committed, inputs, ...(hiddenSalts.length ? { hiddenSalts } : {}),
        ...(!privileged && hiddenNames.size ? { withheldInputs: [...hiddenNames].sort() } : {}) } : {}) };
  }, "submissions:read");
}

export function readArtifact(id: string, name: string, token: string, human: boolean, options: { path?: string; from?: number } = {}): Promise<MaterialRead> {
  if (!filename.test(name)) throw missing();
  return transaction(token, async (client, actor, accounts): Promise<MaterialRead> => {
    await authorize(client, id, actor.id, accounts, human);
    const { rows: [file] } = await client.query<{ name: string; content: Buffer | null; digest: string; bytes: number; format: ArtifactFormat; snapshotId: string | null }>(`SELECT name, content, digest,
      object_bytes::float8 AS bytes, format, snapshot_id AS "snapshotId" FROM vector_competitive_artifacts WHERE submission_id = $1 AND name = $2`, [id, name]);
    if (!file) throw missing();
    const from = options.from ?? 0;
    const range = (size: number) => { if (from > size) throw new PilotError(416, "The requested range starts after the end of the file."); return { start: from, end: size - 1 }; };
    if (file.content) {
      if (options.path !== undefined) throw missing();
      const content = file.content;
      return { name: file.name, sizeBytes: content.length, sha256: file.digest, ...range(content.length), open: async () => Readable.from([content.subarray(from)]) };
    }
    if (options.path === undefined) {
      const { start, end } = range(file.bytes);
      return { name: file.snapshotId ? `${file.name}.tar` : file.name, sizeBytes: file.bytes, sha256: file.digest, start, end, open: async () => start > end ? Readable.from([]) : objectStore().read(file.digest, { start, end }) };
    }
    const { rows: [entry] } = await client.query<{ size: number; sha256: string; offset: number }>(`SELECT size_bytes::float8 AS size, sha256, byte_offset::float8 AS offset FROM vector_snapshot_files
      WHERE snapshot_id = $1 AND path = $2`, [file.snapshotId, FILES_PREFIX + options.path]);
    if (!entry) throw new PilotError(404, "The change set has no new content for that path.");
    const { start, end } = range(entry.size);
    return { name: options.path.split("/").at(-1)!, sizeBytes: entry.size, sha256: entry.sha256, start, end,
      open: async () => start > end ? Readable.from([]) : objectStore().read(file.digest, { start: entry.offset + start, end: entry.offset + end }) };
  }, "submissions:read");
}

/** The whole repository as it is with a delivered change set applied. */
export function artifactRepository(id: string, name: string, token: string, human: boolean): Promise<MaterialRead> {
  if (!filename.test(name)) throw missing();
  return transaction(token, async (client, actor, accounts) => {
    const submission = await authorize(client, id, actor.id, accounts, human);
    const { rows: [file] } = await client.query<{ snapshotId: string | null; digest: string; change: ChangeSummary }>(`SELECT snapshot_id AS "snapshotId", digest, change FROM vector_competitive_artifacts WHERE submission_id = $1 AND name = $2`, [id, name]);
    if (!file?.snapshotId) throw missing();
    const archive = await resultArchive(client, submission.taskId, { ...file, snapshotId: file.snapshotId });
    return { name: `repository-${id.slice(0, 8)}.tar`, sizeBytes: archive.sizeBytes, sha256: file.change.resultTree, start: 0, end: archive.sizeBytes - 1, open: archive.open };
  }, "submissions:read");
}

/** What a delivered change set changes, file by file. */
export function artifactChanges(id: string, name: string, token: string, human: boolean) {
  if (!filename.test(name)) throw missing();
  return transaction(token, async (client, actor, accounts) => {
    const submission = await authorize(client, id, actor.id, accounts, human);
    const { rows: [file] } = await client.query<{ snapshotId: string | null; change: ChangeSummary }>(`SELECT snapshot_id AS "snapshotId", change FROM vector_competitive_artifacts WHERE submission_id = $1 AND name = $2`, [id, name]);
    if (!file?.snapshotId) throw missing();
    return changedFiles(client, submission.taskId, file.snapshotId, file.change);
  }, "submissions:read");
}

export function taskSubmissions(taskId: string, token: string) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketSnapshot(client, taskId);
    if (task.ownerId !== actor.id && !await appointedReviewer(client, task, accounts, actor.id)) throw missing();
    const { rows } = await client.query<Submission>(`SELECT ${submissionColumns} FROM ${entryTables}
      WHERE s.task_id = $1 ORDER BY s.created_at, s.id`, [taskId]);
    return { submissions: rows, criteria: task.draft.criteria };
  });
}

export function sponsorAssessment(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "criterion", "outcome", "reason"]);
  const { submissionId, criterion, outcome, reason } = input;
  if (typeof submissionId !== "string" || !/^[0-9a-f-]{36}$/.test(submissionId) || typeof criterion !== "string"
    || (outcome !== "passed" && outcome !== "failed") || typeof reason !== "string" || reason.trim().length < 12 || reason.length > 2000) {
    throw new PilotError(400, "Choose a committed criterion and provide a reasoned assessment.");
  }
  return chainTransaction(token, { taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    if (task.ownerId !== actor.id) throw missing();
    await currentSubmission(client, submissionId, taskId);
    const observation = await chain.observe(client, task);
    if (observation?.status !== 1) throw new PilotError(409, "The reward must remain confirmed during review.");
    if (task.resolved) throw new PilotError(409, "The final resolution is already frozen.");
    const { submissionEnd, reviewSeconds } = chainTimes(task.draft);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (now >= submissionEnd + reviewSeconds || observation.timestamp >= submissionEnd + reviewSeconds) throw new PilotError(409, "The sponsor review window has ended.");
    if (!task.draft.criteria!.some(item => item.id === criterion && item.method === "sponsor-review@1")) {
      throw new PilotError(400, "The criterion is not assigned to sponsor review.");
    }
    const result = await client.query(`INSERT INTO vector_competitive_assessments (submission_id, criterion, actor_id, outcome, reason)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [submissionId, criterion, actor.id, outcome, reason.trim()]);
    if (!result.rowCount) throw new PilotError(409, "The original sponsor assessment is immutable.");
    return { recorded: true };
  });
}

/** The sponsor tells one participant what to change, while the participant can still submit again. */
export function requestChanges(taskId: string, token: string, value: unknown) {
  const input = object(value);
  onlyKeys(input, ["submissionId", "message", "criteria"]);
  const { submissionId, message, criteria = [] } = input;
  if (typeof submissionId !== "string" || !uuid.test(submissionId)) throw new PilotError(400, "Name the submission.");
  if (typeof message !== "string" || message.trim().length < 12 || message.length > 4000 || message.includes("\0")) throw new PilotError(400, "Say what to change in 12 to 4,000 characters.");
  if (!Array.isArray(criteria) || criteria.length > 50 || criteria.some(item => typeof item !== "string")) throw new PilotError(400, "Name the criteria that this is about.");
  return chainTransaction(token, { taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    if (task.ownerId !== actor.id) throw missing();
    const submission = await currentSubmission(client, submissionId, taskId);
    if (criteria.some(item => !task.draft.criteria!.some(known => known.id === item))) throw new PilotError(400, "Name only criteria of this task.");
    await requireOpen(client, task, chain);
    const entry = (await entryState(client, task, submission.operatorId))!;
    if (entry.reason === "last-revision" || entry.reason === "already-valid") {
      throw new PilotError(409, entry.reason === "last-revision" ? "This participant cannot submit again." : "This submission already meets every requirement.", undefined, undefined, `revision-${entry.reason}`);
    }
    const added = await client.query("INSERT INTO vector_change_requests (submission_id, actor_id, message, criteria) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [submissionId, actor.id, message.trim(), [...new Set(criteria)]]);
    if (!added.rowCount) throw new PilotError(409, "You already asked for changes to this submission. Wait for the next one.");
    await notify(client, { taskId: task.id, kind: "changes-requested", subject: submissionId, recipients: [submission.operatorId], detail: { submissionId } });
    return { recorded: true };
  });
}
