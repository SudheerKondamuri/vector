import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { requireUser } from "../pilot-server/auth.ts";
import { PilotError, unavailable } from "../pilot-server/errors.ts";
import { hasReviewerGrant, requireMarketplace } from "../pilot-server/marketplace-access.ts";
import type { MarketplaceScope } from "../marketplace-access.ts";
import { getPilotStore, poolFor, validateState } from "../pilot-server/store.ts";
import { canonicalJson } from "../vector/canonical.ts";
import { MAX_TASK_INPUT_BYTES, MAX_TASK_INPUTS, type AgreementDraft, type ArtifactFormat, type CompetitiveTask, type InputDescriptor } from "./types.ts";
import { completeDraft, draftInput, settlementProfile } from "./validation.ts";
import { chainTimes, fundingRecord, inspectChain, marketColumns, marketTables, type MarketTask } from "./funding.ts";

type TaskRow = Pick<CompetitiveTask, "id" | "revision" | "state" | "draft"> & { createdAt: Date };
type Actor = ReturnType<typeof requireUser>;
type AccountState = ReturnType<typeof validateState>;
const taskColumns = 'id, revision, state, draft, created_at AS "createdAt"';
const inputColumns = 'id, name, format, size_bytes AS "sizeBytes", digest AS sha256';

export async function transaction<T>(
  token: string | undefined,
  operation: (client: PoolClient, actor: Actor, accounts: AccountState) => Promise<T>,
  scope?: MarketplaceScope,
): Promise<T> {
  if (!("postgres" in getPilotStore()) || !process.env.DATABASE_URL) {
    throw new PilotError(503, "Competitive drafts require PostgreSQL with current migrations.");
  }
  let client: PoolClient | undefined;
  try {
    client = await poolFor(process.env.DATABASE_URL).connect();
    await client.query("BEGIN");
    const account = await client.query("SELECT payload FROM vector_pilot_state WHERE id = 1 FOR SHARE");
    if (!account.rowCount) throw unavailable();
    const accounts = validateState(account.rows[0].payload);
    const actor = scope ? requireMarketplace(accounts, token, scope).user : requireUser(accounts, token);
    if (!actor.emailVerified) throw new PilotError(403, "Verify your email to manage competitive tasks.");
    const result = await operation(client, actor, accounts);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => undefined);
    if (error instanceof PilotError) throw error;
    throw new PilotError(503, "Competitive storage is unavailable. Check PostgreSQL and the installed migrations.");
  } finally {
    client?.release();
  }
}

async function taskFor(client: PoolClient, id: string, owner: string, lock = false): Promise<TaskRow> {
  const result = await client.query<TaskRow>(`SELECT ${taskColumns} FROM vector_competitive_tasks WHERE id = $1 AND owner_id = $2 ${lock ? "FOR UPDATE" : "FOR SHARE"}`, [id, owner]);
  if (!result.rowCount) throw new PilotError(404, "Competitive task not found.");
  return result.rows[0];
}

async function inputList(client: PoolClient, taskId: string) {
  return (await client.query<InputDescriptor>(`SELECT ${inputColumns} FROM vector_competitive_inputs WHERE task_id = $1 ORDER BY name COLLATE "C"`, [taskId])).rows;
}

async function detail(client: PoolClient, task: TaskRow): Promise<CompetitiveTask> {
  const manifest = await client.query<{ digest: string; committed_at: Date }>("SELECT digest, committed_at FROM vector_competitive_manifests WHERE task_id = $1", [task.id]);
  return {
    ...task, createdAt: task.createdAt.toISOString(),
    manifestHash: manifest.rows[0]?.digest ?? null,
    committedAt: manifest.rows[0]?.committed_at.toISOString() ?? null,
    inputs: await inputList(client, task.id),
  };
}

function requireRevision(task: TaskRow, revision: number) {
  if (task.revision !== revision) throw new PilotError(409, "This draft changed. Reload it and review the latest revision.");
}

function editable(task: TaskRow, revision: number) {
  if (task.state !== "draft") throw new PilotError(409, "Committed agreements and their inputs are immutable.");
  requireRevision(task, revision);
}

export function listTasks(token?: string) {
  return transaction(token, async (client, actor, accounts) => {
    const items = await client.query<Pick<TaskRow, "id" | "state"> & { title: string | null }>(
      "SELECT id, state, draft->>'title' AS title FROM vector_competitive_tasks WHERE owner_id = $1 ORDER BY created_at DESC, id", [actor.id],
    );
    let settlementReady = false;
    try { settlementReady = Boolean(settlementProfile()); }
    catch (error) { if (!(error instanceof PilotError)) throw error; }
    return {
      tasks: items.rows, settlementReady,
      reviewers: accounts.users.filter(user => user.id !== actor.id && hasReviewerGrant(accounts, user.id)).map(({ id, name }) => ({ id, name })),
    };
  });
}

export function getTask(id: string, token?: string) {
  return transaction(token, async (client, actor) => detail(client, await taskFor(client, id, actor.id)));
}

export function createDraft(draft: AgreementDraft, token?: string) {
  return transaction(token, async (client, actor) => {
    const { rows: [task] } = await client.query<TaskRow>(
      `INSERT INTO vector_competitive_tasks (id, owner_id, draft) VALUES ($1, $2, $3::jsonb) RETURNING ${taskColumns}`, [randomUUID(), actor.id, JSON.stringify(draft)],
    );
    return detail(client, task);
  });
}

export function updateDraft(id: string, revision: number, draft: AgreementDraft, token?: string) {
  return transaction(token, async (client, actor) => {
    editable(await taskFor(client, id, actor.id, true), revision);
    const { rows: [task] } = await client.query<TaskRow>(
      `UPDATE vector_competitive_tasks SET draft = $2::jsonb, revision = revision + 1 WHERE id = $1 RETURNING ${taskColumns}`, [id, JSON.stringify(draft)],
    );
    return detail(client, task);
  });
}

export function addInput(id: string, revision: number, info: { name: string; format: ArtifactFormat }, content: Buffer, token?: string) {
  return transaction(token, async (client, actor) => {
    editable(await taskFor(client, id, actor.id, true), revision);
    const files = await inputList(client, id);
    if (files.some(file => file.name === info.name)) throw new PilotError(409, "An attachment already uses this name.");
    if (files.length >= MAX_TASK_INPUTS || files.reduce((bytes, file) => bytes + file.sizeBytes, content.length) > MAX_TASK_INPUT_BYTES) {
      throw new PilotError(413, "A task can contain up to 16 attachments and 4 MiB of input data.");
    }
    await client.query("INSERT INTO vector_competitive_inputs (id, task_id, name, format, content) VALUES ($1, $2, $3, $4, $5)", [randomUUID(), id, info.name, info.format, content]);
    return detail(client, await taskFor(client, id, actor.id));
  });
}

export function removeInput(id: string, inputId: string, revision: number, token?: string) {
  return transaction(token, async (client, actor) => {
    editable(await taskFor(client, id, actor.id, true), revision);
    const result = await client.query("DELETE FROM vector_competitive_inputs WHERE task_id = $1 AND id = $2", [id, inputId]);
    if (!result.rowCount) throw new PilotError(404, "Attachment not found.");
    return detail(client, await taskFor(client, id, actor.id));
  });
}

export function downloadInput(id: string, inputId: string, token?: string) {
  return transaction(token, async (client, actor) => {
    await taskFor(client, id, actor.id);
    const { rows: [item] } = await client.query<{ name: string; content: Buffer }>("SELECT name, content FROM vector_competitive_inputs WHERE task_id = $1 AND id = $2", [id, inputId]);
    if (!item) throw new PilotError(404, "Attachment not found.");
    return item;
  });
}

export function commitDraft(id: string, revision: number, token?: string) {
  return transaction(token, async (client, actor, accounts) => {
    const task = await taskFor(client, id, actor.id, true);
    requireRevision(task, revision);
    if (task.state === "committed") return detail(client, task);
    editable(task, revision);
    const terms = completeDraft(draftInput(task.draft));
    const settlement = settlementProfile();
    if (!settlement) throw new PilotError(409, "An approved competitive settlement profile is required before commitment.");
    const reviewer = (id: string) => {
      if (id === actor.id || !hasReviewerGrant(accounts, id)) throw new PilotError(409, "Each reviewer must hold an active grant and be independent of the sponsor.");
      return id;
    };
    const { primaryReviewerId, backupReviewerId, reviewHours, challengeHours, ...agreement } = terms;
    const manifest = canonicalJson({
      schemaVersion: 2,
      taskId: id,
      sponsorId: actor.id,
      ...agreement,
      inputs: await inputList(client, id),
      selection: { ...agreement.selection, tieBreak: ["submission-time", "submission-id"] },
      review: { reviewHours, challengeHours, primaryReviewerId: reviewer(primaryReviewerId), backupReviewerId: reviewer(backupReviewerId) },
      settlement,
    });
    await client.query("INSERT INTO vector_competitive_manifests (task_id, content) VALUES ($1, $2)", [id, Buffer.from(manifest, "utf8")]);
    return detail(client, await taskFor(client, id, actor.id));
  });
}

export function abandonCommitment(id: string, token?: string) {
  return transaction(token, async (client, actor) => {
    const task = await taskFor(client, id, actor.id, true);
    if (task.state === "abandoned") return detail(client, task);
    if (task.state !== "committed") throw new PilotError(409, "Only an unfunded commitment can be abandoned.");
    const { rows: [market] } = await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id=$1`, [id]);
    const intent = market && fundingRecord(market);
    if (intent) {
      const observation = await inspectChain(market, intent);
      if (observation.recorded || observation.timestamp < chainTimes(task.draft).submissionEnd) {
        throw new PilotError(409, "A funding plan exists. Abandonment needs a confirmed elapsed submission deadline with no deposit.");
      }
    }
    const { rows: [abandoned] } = await client.query<TaskRow>(
      `UPDATE vector_competitive_tasks SET state = 'abandoned' WHERE id = $1 RETURNING ${taskColumns}`, [id],
    );
    return detail(client, abandoned);
  });
}

export function downloadManifest(id: string, token?: string) {
  return transaction(token, async (client, actor) => {
    await taskFor(client, id, actor.id);
    const { rows: [manifest] } = await client.query<{ content: Buffer; digest: string }>(
      "SELECT content, digest FROM vector_competitive_manifests WHERE task_id = $1", [id],
    );
    if (!manifest) throw new PilotError(404, "No committed manifest exists.");
    return manifest;
  });
}
