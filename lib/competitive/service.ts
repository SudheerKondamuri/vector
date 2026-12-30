import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { PoolClient } from "pg";
import { PilotError, unavailable } from "../platform/errors.ts";
import { known } from "../platform/report.ts";
import type { MarketplaceScope } from "../marketplace-access.ts";
import { authorize, hasReviewerGrant, lookupToken, reviewerDirectory, type Actor, type Directory } from "./identity.ts";
import { canonicalJson } from "../platform/canonical.ts";
import { MAX_TASK_INPUT_BYTES, MAX_TASK_INPUTS, type AgreementDraft, type ArtifactFormat, type CompetitiveTask, type InputDescriptor } from "./types.ts";
import { checkCriterionInputs, completeDraft, draftInput, settlementProfile } from "./validation.ts";
import { agreementPolicies } from "./policies.ts";
import { buildCommitment, HIDDEN_SALT_BYTES, hiddenCommitment, MANIFEST_SCHEMA } from "./commitment.ts";
import { sandboxProfile, type SandboxProfile } from "../verification/profile.ts";
import { checkImages, checksProblem } from "../work/checks.ts";
import { sealedBaseline, setupPlan, setupState } from "../work/setup.ts";
import { continuation, materialList } from "../work/records.ts";
import { deliverableProblem } from "../work/deliver.ts";
import { reviewerAnswers, type Answer } from "./appointments.ts";
import { notify } from "./notifications.ts";
import { lifecycleColumns, lifecycleOf, lifecycleRow, sponsorActions, tokenDisplay, type LifecycleRow } from "./status.ts";
import { chainTimes, fundingRecord, marketColumns, marketTables, type MarketTask } from "./funding.ts";
import { chainAdmission, database } from "./admission.ts";
import { chainChanged, chainView, inspectTasks, observationTicket, settleObservations, type ChainView, type Observation } from "./observation.ts";

type TaskRow = Pick<CompetitiveTask, "id" | "revision" | "state" | "draft"> & { createdAt: Date };
type AccountState = Directory;
const taskColumns = 'id, revision, state, draft, created_at AS "createdAt"';
const inputColumns = 'id, name, format, size_bytes AS "sizeBytes", digest AS sha256, visibility';

export async function transaction<T>(
  token: string | undefined,
  operation: (client: PoolClient, actor: Actor, accounts: AccountState) => Promise<T>,
  scope?: MarketplaceScope,
): Promise<T> {
  const pool = database();
  let client: PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const actor = authorize(await lookupToken(client, token, true), scope);
    const accounts = await reviewerDirectory(client, true);
    const result = await operation(client, actor, accounts);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client?.query("ROLLBACK").catch(() => undefined);
    throw known(error, "marketplace", unavailable());
  } finally {
    client?.release();
  }
}


/** Chain reads bound to one task, prepared before its locking transaction began. */
export interface TaskChain<P> {
  /** The validated, recorded observation for the task's funding intent, or null when the task has none. */
  observe(client: PoolClient, task: MarketTask): Promise<Observation | null>;
  /** The operation-specific chain data prepared before the transaction. */
  prepared(): P;
}

type Prepare<P> = (task: MarketTask, observation: Observation | null, context: { actor: Actor; view: () => Promise<ChainView> }) => Promise<P>;

/**
 * Runs `operation` in the same locking transaction as `transaction`, after doing its chain I/O without any database lock.
 * Phase one authenticates against an unlocked account snapshot so anonymous callers cause no RPC, reads the task row
 * without locking it, then performs every RPC read. RPC failures are captured and only thrown where the operation asks
 * for chain data, so authorization and validation errors keep their original precedence. Phase two re-authenticates,
 * re-reads and locks what it writes, and accepts the prepared observation only if no conflicting one was recorded since.
 */
export async function chainTransaction<T, P = undefined>(
  token: string | undefined,
  options: { scope?: MarketplaceScope; taskId: string; prepare?: Prepare<P>; readOnly?: boolean },
  operation: (client: PoolClient, actor: Actor, accounts: AccountState, chain: TaskChain<P>) => Promise<T>,
): Promise<T> {
  const admission = await chainAdmission(token);
  const actor = authorize(admission.lookup, options.scope);
  let snapshot: MarketTask | undefined;
  try {
    snapshot = (await database().query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = $1`, [options.taskId])).rows[0];
  } catch (error) { throw known(error, "marketplace", unavailable()); }
  let observed: Observation | PilotError | null = null;
  let prepared: { value: P } | { error: unknown } | null = null;
  if (snapshot?.state === "committed") {
    if (fundingRecord(snapshot)) observed = (await inspectTasks([snapshot], admission.notBefore)).get(snapshot.id) ?? null;
    if (options.prepare) {
      try {
        const observation = observed instanceof PilotError ? null : observed;
        prepared = { value: await options.prepare(snapshot, observation, { actor, view: () => chainView(snapshot!.profile, admission.notBefore) }) };
      } catch (error) { prepared = { error }; }
    }
  }
  const chain = taskChain(snapshot, observed, prepared, admission.ticket, !options.readOnly);
  return transaction(token, (client, current, accounts) => operation(client, current, accounts, chain), options.scope);
}

function taskChain<P>(snapshot: MarketTask | undefined, observed: Observation | PilotError | null, prepared: { value: P } | { error: unknown } | null, ticket: string, persist: boolean): TaskChain<P> {
  let settled: Promise<Observation | null> | undefined;
  return {
    observe(client, task) {
      settled ??= (async () => {
        // Funding rows are immutable, so the only possible change is a funding intent created by a concurrent request.
        if (task.escrowKey !== (snapshot?.escrowKey ?? null)) throw chainChanged();
        if (!task.escrowKey) return null;
        if (observed instanceof PilotError) throw observed;
        if (!observed) throw chainChanged();
        const conflicts = await settleObservations(client, ticket, [{ taskId: task.id, observation: observed }], persist);
        if (conflicts.size) throw chainChanged();
        return observed;
      })();
      return settled;
    },
    prepared() {
      if (!prepared) throw chainChanged();
      if ("error" in prepared) throw prepared.error;
      return prepared.value;
    },
  };
}

/**
 * `chainTransaction` for the deployment's own processes, which act by the committed rules and not for an account. The operation
 * must lock the task itself (`marketTask`). Errors are thrown, whatever they are.
 */
export async function processTransaction<T>(taskId: string, operation: (client: PoolClient, chain: TaskChain<undefined>) => Promise<T>): Promise<T> {
  const client = await database().connect();
  try {
    await client.query("BEGIN");
    const ticket = await observationTicket(client);
    await client.query("COMMIT");
    const notBefore = performance.now();
    const { rows: [snapshot] } = await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id = $1`, [taskId]);
    const observed = snapshot && fundingRecord(snapshot) ? (await inspectTasks([snapshot], notBefore)).get(taskId) ?? null : null;
    await client.query("BEGIN");
    const result = await operation(client, taskChain<undefined>(snapshot, observed, null, ticket, true));
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

/** SQL: a draft that its sponsor deleted. Only its ID is left, for the audit record. */
const deleted = "(state = 'abandoned' AND draft = '{}'::jsonb)";

async function taskFor(client: PoolClient, id: string, owner: string, lock = false): Promise<TaskRow> {
  const result = await client.query<TaskRow>(`SELECT ${taskColumns} FROM vector_competitive_tasks WHERE id = $1 AND owner_id = $2 AND NOT ${deleted} ${lock ? "FOR UPDATE" : "FOR SHARE"}`, [id, owner]);
  if (!result.rowCount) throw new PilotError(404, "Competitive task not found.");
  return result.rows[0];
}

async function inputList(client: PoolClient, taskId: string) {
  return (await client.query<InputDescriptor>(`SELECT ${inputColumns} FROM vector_competitive_inputs WHERE task_id = $1 ORDER BY name COLLATE "C"`, [taskId])).rows;
}

async function detail(client: PoolClient, task: TaskRow): Promise<CompetitiveTask> {
  const manifest = await client.query<{ digest: string; committed_at: Date }>("SELECT digest, committed_at FROM vector_competitive_manifests WHERE task_id = $1", [task.id]);
  const lifecycle = lifecycleOf(await lifecycleRow(client, task.id));
  const answers = task.state === "draft" ? null : await reviewerAnswers(client, task.id, task.draft);
  const accepted = ({ state, at }: Answer) => state === "accepted" ? at : null;
  const declined = ({ state, at, reason }: Answer) => state === "declined" ? { at: at!, reason } : null;
  return {
    ...task, createdAt: task.createdAt.toISOString(),
    manifestHash: manifest.rows[0]?.digest ?? null,
    committedAt: manifest.rows[0]?.committed_at.toISOString() ?? null,
    inputs: await inputList(client, task.id),
    materials: await materialList(client, task.id),
    continues: await continuation(client, task.id),
    // When each reviewer accepted, or that they declined (null: no answer yet). Funding needs both to accept. Null for an agreement without reviewers.
    reviewerAcceptance: answers && { primary: accepted(answers.primary), backup: accepted(answers.backup) },
    reviewerRefusals: answers && { primary: declined(answers.primary), backup: declined(answers.backup) },
    lifecycle, actions: sponsorActions(lifecycle.phase),
  };
}

function requireRevision(task: TaskRow, revision: number) {
  if (task.revision !== revision) throw new PilotError(409, "This draft changed. Reload it and review the latest revision.", undefined, undefined, "revision-conflict");
}

function editable(task: TaskRow, revision: number) {
  if (task.state !== "draft") throw new PilotError(409, "Committed agreements and their inputs are immutable.");
  requireRevision(task, revision);
}

/** Locks the owner's draft at the revision they last read. */
export async function editableTask(client: PoolClient, id: string, owner: string, revision: number) {
  const task = await taskFor(client, id, owner, true);
  editable(task, revision);
  return task;
}

/** The owner's task as it is now, without changing it. */
export const draftFor = (client: PoolClient, id: string, owner: string) => taskFor(client, id, owner);

export function deploymentSandbox(): SandboxProfile | null {
  try { return sandboxProfile(); } catch (error) { throw new PilotError(503, (error as Error).message); }
}

export function listTasks(token?: string) {
  return transaction(token, async (client, actor, accounts) => {
    const rows = await client.query<Pick<TaskRow, "id" | "state" | "createdAt"> & LifecycleRow & { title: string | null; manifestHash: string | null; submissions: number; proposals: number }>(
      `SELECT t.id, t.state, t.draft, t.draft->>'title' AS title, t.created_at AS "createdAt", ${lifecycleColumns}, (SELECT m.digest FROM vector_competitive_manifests m WHERE m.task_id = t.id) AS "manifestHash",
        (SELECT count(*)::int FROM vector_competitive_entries s WHERE s.task_id = t.id) AS submissions,
        CASE WHEN vector_competitive_slots_used(t.id) = 0 THEN (SELECT count(*)::int FROM vector_proposals p WHERE p.task_id = t.id AND p.state = 'open') ELSE 0 END AS proposals
       FROM vector_competitive_tasks t WHERE t.owner_id = $1 AND NOT ${deleted} ORDER BY t.created_at DESC, t.id`, [actor.id],
    );
    const items = { rows: rows.rows.map(({ id, state, title, manifestHash, createdAt, submissions, proposals, ...row }) => {
      const lifecycle = lifecycleOf({ ...row, state });
      return { id, state, title, manifestHash, createdAt, submissions, /** Proposals that the sponsor can choose from now. */ proposals: lifecycle.phase === "open" ? proposals : 0, lifecycle, actions: sponsorActions(lifecycle.phase) };
    }) };
    let profile: ReturnType<typeof settlementProfile> = null;
    try { profile = settlementProfile(); }
    catch (error) { if (!(error instanceof PilotError)) throw error; }
    // Reviewer grant holders a sponsor can appoint. walletLinked tells the sponsor whether the reviewer can accept now
    // (acceptance needs a linked wallet, which becomes the reviewer's signing address in the escrow).
    const candidates = [...accounts].filter(([id]) => id !== actor.id);
    const { rows: linked } = await client.query<{ user_id: string }>("SELECT user_id FROM vector_competitive_wallets WHERE user_id = ANY($1::text[])",
      [candidates.map(([id]) => id)]);
    const withWallet = new Set(linked.map(row => row.user_id));
    return {
      tasks: items.rows, settlementReady: Boolean(profile), /** Signs settled outcomes of new agreements. With one, a task that automatic checks decide needs no reviewers. */ attestor: profile?.attestor ?? null, token: tokenDisplay(),
      reviewers: candidates.map(([id, name]) => ({ id, name, walletLinked: withWallet.has(id) })),
    };
  });
}

export function getTask(id: string, token?: string) {
  return transaction(token, async (client, actor) => detail(client, await taskFor(client, id, actor.id)));
}

/** Drafts, and agreements that still wait for their deposit. */
export const MAX_UNFUNDED_TASKS = 100;

/** Starts a draft and returns its ID. An account that lets many tasks lie is asked to tidy up first. */
export async function newDraft(client: PoolClient, owner: string, draft: AgreementDraft) {
  const { rows: [{ unfunded }] } = await client.query<{ unfunded: number }>(`SELECT count(*)::int AS unfunded FROM vector_competitive_tasks t WHERE t.owner_id = $1 AND (t.state = 'draft'
    OR (t.state = 'committed' AND (t.draft->>'submissionDeadline')::timestamptz > clock_timestamp()
      AND NOT EXISTS (SELECT FROM vector_competitive_chain_observations o WHERE o.task_id = t.id AND o.status > 0)))`, [owner]);
  if (unfunded >= MAX_UNFUNDED_TASKS) {
    throw new PilotError(409, `You have ${MAX_UNFUNDED_TASKS} drafts and tasks without a deposit. Delete a draft or cancel a task first.`, undefined, undefined, "too-many-drafts");
  }
  const id = randomUUID();
  await client.query("INSERT INTO vector_competitive_tasks (id, owner_id, draft) VALUES ($1, $2, $3::jsonb)", [id, owner, JSON.stringify(draft)]);
  return id;
}

export function createDraft(draft: AgreementDraft, token?: string) {
  return transaction(token, async (client, actor) => detail(client, await taskFor(client, await newDraft(client, actor.id, draft), actor.id)));
}

/** Deletes a draft with its text and files. The worker removes stored files that nothing else uses. */
export function deleteDraft(id: string, revision: number, token?: string) {
  return transaction(token, async (client, actor) => {
    const task = await taskFor(client, id, actor.id, true);
    if (task.state !== "draft") throw new PilotError(409, "Only a draft can be deleted. Fixed terms stay on record.");
    requireRevision(task, revision);
    await client.query("DELETE FROM vector_competitive_inputs WHERE task_id = $1", [id]);
    await client.query("DELETE FROM vector_task_materials WHERE task_id = $1", [id]);
    await client.query("UPDATE vector_setup_checks SET status = 'superseded' WHERE task_id = $1 AND status IN ('queued', 'running')", [id]);
    await client.query("UPDATE vector_setup_checks SET results = '[]', logs = '[]' WHERE task_id = $1 AND status = 'done'", [id]);
    await client.query("UPDATE vector_competitive_tasks SET state = 'abandoned', draft = '{}' WHERE id = $1", [id]);
    return { deleted: id };
  });
}

/**
 * A new draft with the terms and files of an agreement that the same sponsor committed earlier. Left out is what cannot be used
 * again: a deadline that has passed, and reviewers who declined it or are no longer reviewers.
 */
export function copyTask(id: string, token?: string) {
  return transaction(token, async (client, actor, accounts) => {
    const source = await taskFor(client, id, actor.id);
    if (source.state === "draft") throw new PilotError(409, "This is still a draft. Change it instead.");
    const { submissionDeadline, primaryReviewerId, backupReviewerId, ...terms } = source.draft;
    const answers = await reviewerAnswers(client, id, source.draft);
    const usable = (reviewer: string | undefined, answer?: Answer) => reviewer && answer?.state !== "declined" && hasReviewerGrant(accounts, reviewer) ? reviewer : undefined;
    const primary = usable(primaryReviewerId, answers?.primary), backup = usable(backupReviewerId, answers?.backup);
    const draft: AgreementDraft = { ...terms, ...(submissionDeadline && Date.parse(submissionDeadline) > Date.now() ? { submissionDeadline } : {}),
      ...(primary ? { primaryReviewerId: primary } : {}), ...(backup ? { backupReviewerId: backup } : {}) };
    const copy = await newDraft(client, actor.id, draft);
    await client.query(`INSERT INTO vector_competitive_inputs (id, task_id, name, format, content, visibility)
      SELECT gen_random_uuid(), $2, name, format, content, visibility FROM vector_competitive_inputs WHERE task_id = $1`, [id, copy]);
    await client.query(`INSERT INTO vector_task_materials (id, task_id, kind, name, snapshot_id, object_sha256, size_bytes)
      SELECT gen_random_uuid(), $2, kind, name, snapshot_id, object_sha256, size_bytes FROM vector_task_materials WHERE task_id = $1`, [id, copy]);
    await client.query("INSERT INTO vector_follow_ups (task_id, submission_id) SELECT $2, submission_id FROM vector_follow_ups WHERE task_id = $1", [id, copy]);
    return detail(client, await taskFor(client, copy, actor.id));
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

export function addInput(id: string, revision: number, info: { name: string; format: ArtifactFormat; visibility?: "public" | "hidden" }, content: Buffer, token?: string) {
  return transaction(token, async (client, actor) => {
    editable(await taskFor(client, id, actor.id, true), revision);
    const files = await inputList(client, id);
    if (files.some(file => file.name === info.name) || (await materialList(client, id)).some(item => item.name === info.name)) throw new PilotError(409, "An attachment already uses this name.");
    if (files.length >= MAX_TASK_INPUTS || files.reduce((bytes, file) => bytes + file.sizeBytes, content.length) > MAX_TASK_INPUT_BYTES) {
      throw new PilotError(413, "A task can contain up to 16 attachments and 4 MiB of input data.");
    }
    await client.query("INSERT INTO vector_competitive_inputs (id, task_id, name, format, content, visibility) VALUES ($1, $2, $3, $4, $5, $6)",
      [randomUUID(), id, info.name, info.format, content, info.visibility ?? "public"]);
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
    const settlement = settlementProfile();
    const terms = completeDraft(draftInput(task.draft), Boolean(settlement?.attestor));
    if (!settlement) throw new PilotError(409, "An approved competitive settlement profile is required before commitment.");
    const reviewer = (id: string) => {
      if (id === actor.id || !hasReviewerGrant(accounts, id)) throw new PilotError(409, "Each reviewer must hold an active grant and be independent of the sponsor.");
      return id;
    };
    const { primaryReviewerId, backupReviewerId, reviewHours, challengeHours, participation: _participation, work, ...agreement } = terms;
    const stored = await inputList(client, id);
    checkCriterionInputs(agreement.criteria, stored);
    const materials = await materialList(client, id);
    const problem = deliverableProblem(agreement.deliverables, materials.some(item => item.kind === "repository"));
    if (problem) throw new PilotError(400, problem);
    const { rows: texts } = await client.query<{ name: string; content: Buffer }>("SELECT name, content FROM vector_competitive_inputs WHERE task_id = $1", [id]);
    // Hidden material is committed by a salted commitment, never by its plain digest or size (schema 4).
    const salts = new Map(stored.filter(input => input.visibility === "hidden").map(input => [input.id, randomBytes(HIDDEN_SALT_BYTES)]));
    const inputs = stored.map(input => {
      const salt = salts.get(input.id);
      if (!salt) return input;
      const { id: inputId, name, format, visibility } = input;
      return { id: inputId, name, format, visibility, commitment: hiddenCommitment(salt, texts.find(row => row.name === name)!.content) };
    });
    const sandbox = deploymentSandbox();
    // Schema 3 and later bind the evaluator, environment, configuration digests and hidden material (lib/competitive/commitment.ts).
    const blocked = await checksProblem(client, id, agreement.criteria, agreement.deliverables, materials);
    if (blocked) throw new PilotError(400, blocked);
    let images: Record<string, string>;
    try { images = checkImages(agreement.criteria, sandbox); } catch (error) { throw new PilotError(400, (error as Error).message); }
    const verification = buildCommitment(agreement.criteria, inputs, sandbox, name => texts.find(row => row.name === name)?.content.toString("utf8"),
      agreement.deliverables ?? [], images);
    const plan = await setupPlan(client, id, task.draft, sandbox);
    const setup = plan && await setupState(client, id, task.draft, plan.configuration);
    if (setup && setup.state !== "done") throw new PilotError(409, setup.state === "needed" ? "Run the setup check first. It tries these checks on the original repository." : "The setup check has not finished yet.", undefined, undefined, "setup-check-required");
    if (setup?.problems.length) throw new PilotError(409, setup.problems.join(" "), undefined, undefined, "setup-check-failed");
    const origin = await continuation(client, id);
    const manifest = canonicalJson({
      schemaVersion: MANIFEST_SCHEMA,
      taskId: id,
      sponsorId: actor.id,
      ...agreement,
      inputs,
      work: work ?? { access: "participants" },
      materials,
      // Which of these materials are accepted work of an earlier task. Its title stays with the sponsor.
      ...(origin?.materials.length ? { continues: { taskId: origin.taskId, manifestHash: origin.manifestHash, submissionId: origin.submissionId, materials: origin.materials } } : {}),
      selection: { ...agreement.selection, tieBreak: ["submission-time", "submission-id"] },
      review: { reviewHours, challengeHours, primaryReviewerId: primaryReviewerId ? reviewer(primaryReviewerId) : null, backupReviewerId: backupReviewerId ? reviewer(backupReviewerId) : null },
      settlement,
      verification,
      // Provisional MVP policies, fixed with the agreement. See lib/competitive/policies.ts.
      policies: agreementPolicies(terms, settlement),
      // What these checks say about the original repository, for participants to judge the work from.
      ...(setup ? { setupCheck: sealedBaseline(agreement.criteria, setup) } : {}),
    });
    await client.query("INSERT INTO vector_competitive_manifests (task_id, content) VALUES ($1, $2)", [id, Buffer.from(manifest, "utf8")]);
    for (const [inputId, salt] of salts) await client.query("INSERT INTO vector_competitive_hidden_salts (input_id, salt) VALUES ($1, $2)", [inputId, salt]);
    await notify(client, { taskId: id, kind: "appointed", subject: "reviewer", recipients: [primaryReviewerId, backupReviewerId] });
    return detail(client, await taskFor(client, id, actor.id));
  });
}

export function abandonCommitment(id: string, token?: string) {
  return chainTransaction(token, { taskId: id }, async (client, actor, _accounts, chain) => {
    const task = await taskFor(client, id, actor.id, true);
    if (task.state === "abandoned") return detail(client, task);
    if (task.state !== "committed") throw new PilotError(409, "This is still a draft. Delete it instead.");
    const { rows: [market] } = await client.query<MarketTask>(`SELECT ${marketColumns} FROM ${marketTables} WHERE t.id=$1`, [id]);
    const intent = market && fundingRecord(market);
    if (intent) {
      const observation = (await chain.observe(client, market))!;
      if (observation.recorded || observation.timestamp < chainTimes(task.draft).submissionEnd) {
        throw new PilotError(409, "You asked for the deposit already, and it can still arrive. The task can be closed once its time to submit has passed without it.", undefined, undefined, "deposit-may-arrive");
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
