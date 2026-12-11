import { randomUUID } from "node:crypto";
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

export type Submission = { id: string; taskId: string; operatorId: string; bundleHash: string; createdAt: Date; payoutAddress: string };
export const submissionColumns = `s.id, s.task_id AS "taskId", s.operator_id AS "operatorId", s.bundle_hash AS "bundleHash",
  s.created_at AS "createdAt", r.payout_address AS "payoutAddress"`;
export const submissionTables = `vector_competitive_submissions s JOIN vector_competitive_reservations r ON r.id = s.reservation_id`;
const missing = () => new PilotError(404, "Submission not found.");
const filename = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function uploadFiles(task: MarketTask, value: unknown) {
  const bundle = object(value);
  onlyKeys(bundle, ["manifestHash", "artifacts"]);
  if (bundle.manifestHash !== task.digest) throw new PilotError(409, "Accept the current manifest hash before submitting.");
  const expected = task.draft.deliverables!;
  if (!Array.isArray(bundle.artifacts) || bundle.artifacts.length !== expected.length) throw new PilotError(400, "Include every committed deliverable once.");
  let size = 0;
  const unique = new Set<string>();
  const files = bundle.artifacts.map(item => {
    const raw = object(item);
    onlyKeys(raw, ["name", "base64"]);
    const declared = expected.find(requirement => requirement.name === raw.name);
    if (!declared || unique.has(declared.name)) throw new PilotError(400, "Each file must match a distinct deliverable name.");
    unique.add(declared.name);
    let content: Buffer;
    try { content = decodeArtifact(raw.base64); artifactText(content); }
    catch { throw new PilotError(400, "Submit bounded UTF-8 files using canonical Base64."); }
    size += content.length;
    if (size > 4 * 1048576) throw new PilotError(413, "Submissions may contain up to 4 MiB of files.");
    return { ...declared, content, sha256: sha256(content) };
  }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  const bundleHash = sha256(canonicalJson(files.map(({ name, format, sha256 }) => ({ name, format, sha256 }))));
  return { files, bundleHash };
}

export function submitArtifacts(taskId: string, token: string, value: unknown) {
  return chainTransaction(token, { scope: "submissions:write", taskId }, async (client, actor, _accounts, chain) => {
    const task = await marketTask(client, taskId);
    if (participantConflict(task, actor.id)) throw new PilotError(403, "Appointed reviewers and sponsors cannot submit to this task.");
    const { files, bundleHash } = uploadFiles(task, value);
    const { rows: [prior] } = await client.query<Submission>(`SELECT ${submissionColumns} FROM ${submissionTables}
      WHERE s.task_id = $1 AND s.operator_id = $2`, [taskId, actor.id]);
    if (prior) {
      if (prior.bundleHash !== bundleHash) throw new PilotError(409, "You already submitted a different immutable artifact bundle.");
      return { submission: prior, created: false };
    }
    await requireOpen(client, task, chain);
    const reservation = await activeReservation(client, taskId, actor.id);
    if (!reservation || reservation.state !== "active") throw new PilotError(409, "Reserve an active submission slot first.");
    const id = randomUUID();
    await client.query(`INSERT INTO vector_competitive_submissions (id, task_id, reservation_id, operator_id, bundle_hash)
      VALUES ($1,$2,$3,$4,$5)`, [id, taskId, reservation.id, actor.id, bundleHash]);
    for (const file of files) await client.query(`INSERT INTO vector_competitive_artifacts (submission_id,name,format,content)
      VALUES ($1,$2,$3,$4)`, [id, file.name, file.format, file.content]);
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

export function inspectSubmission(id: string, token: string, human: boolean, replay = false) {
  return transaction(token, async (client, actor, accounts) => {
    // Privilege is granted only by positive membership (sponsor or appointed reviewer), never by exclusion.
    const { submission, privileged } = await access(client, id, actor.id, accounts, human);
    const { rows: artifacts } = await client.query(`SELECT name, format, digest AS sha256, octet_length(content) AS "sizeBytes"
      ${replay ? ", replace(encode(content, 'base64'), E'\\n', '') AS base64" : ""}
      FROM vector_competitive_artifacts WHERE submission_id = $1 ORDER BY name COLLATE "C"`, [id]);
    const evidence = await evidenceData(client, id);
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
    return { submission, artifacts, ...evidence, manifestHash: manifest.digest, ...(privileged && restricted.length ? { restricted } : {}),
      ...(replay ? { manifest: committed, inputs, ...(hiddenSalts.length ? { hiddenSalts } : {}),
        ...(!privileged && hiddenNames.size ? { withheldInputs: [...hiddenNames].sort() } : {}) } : {}) };
  }, "submissions:read");
}

export function readArtifact(id: string, name: string, token: string, human: boolean) {
  if (!filename.test(name)) throw missing();
  return transaction(token, async (client, actor, accounts) => {
    await authorize(client, id, actor.id, accounts, human);
    const { rows: [file] } = await client.query<{ name: string; content: Buffer }>("SELECT name, content FROM vector_competitive_artifacts WHERE submission_id = $1 AND name = $2", [id, name]);
    if (!file) throw missing();
    return file;
  }, "submissions:read");
}

export function taskSubmissions(taskId: string, token: string) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await marketSnapshot(client, taskId);
    if (task.ownerId !== actor.id && !await appointedReviewer(client, task, accounts, actor.id)) throw missing();
    const { rows } = await client.query<Submission>(`SELECT ${submissionColumns} FROM ${submissionTables}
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
    if (task.ownerId !== actor.id || (await submissionById(client, submissionId)).taskId !== taskId) throw missing();
    const observation = await chain.observe(client, task);
    if (observation?.status !== 1) throw new PilotError(409, "The reward must remain confirmed during review.");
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
