/** Asking for a setup check of a draft, and reading its result. The worker runs it (lib/work/setup.ts). */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { PilotError } from "../platform/errors.ts";
import { adapter } from "../verification/adapters.ts";
import { checksProblem } from "../work/checks.ts";
import { setupPlan, setupState, type SetupCheck } from "../work/setup.ts";
import { deploymentSandbox, draftFor, editableTask, transaction } from "./service.ts";
import type { AgreementDraft, InputDescriptor } from "./types.ts";
import { checkCriterionInputs } from "./validation.ts";

/** Each check can occupy a sandbox for many minutes, so an account can have two at a time and forty a day. */
const ACTIVE = 2;
const DAILY = 40;

async function planned(client: PoolClient, id: string, draft: AgreementDraft) {
  try { return await setupPlan(client, id, draft, deploymentSandbox()); }
  catch (error) { throw error instanceof PilotError ? error : new PilotError(400, (error as Error).message); }
}

/** Null when no check of the task runs commands. */
export function getSetupCheck(id: string, token?: string): Promise<SetupCheck | null> {
  return transaction(token, async (client, actor) => {
    const { draft } = await draftFor(client, id, actor.id);
    const plan = await planned(client, id, draft);
    return plan && setupState(client, id, draft, plan.configuration);
  });
}

export async function requestSetupCheck(id: string, revision: number, token?: string): Promise<SetupCheck> {
  // Limits are returned, not thrown, so the outdated check stays cancelled even if a new one has to wait.
  const outcome = await transaction(token, async (client, actor): Promise<SetupCheck | PilotError> => {
    const { draft } = await editableTask(client, id, actor.id, revision);
    const criteria = (draft.criteria ?? []).filter(item => !item.unfinished), open = draft.criteria?.find(item => item.unfinished && adapter(item.method).check);
    if (open) throw new PilotError(409, `Criterion ${open.id} (${open.method}): ${open.unfinished}`);
    const plan = await planned(client, id, draft);
    if (!plan) throw new PilotError(409, "None of these checks runs a command, so there is nothing to try.");
    const { rows: inputs } = await client.query<InputDescriptor>("SELECT name, format FROM vector_competitive_inputs WHERE task_id = $1", [id]);
    checkCriterionInputs(criteria, inputs);
    const problem = await checksProblem(client, id, criteria, draft.deliverables ?? [], plan.materials);
    if (problem) throw new PilotError(400, problem);
    const current = await setupState(client, id, draft, plan.configuration);
    if (current.state === "queued" || current.state === "running") return current;
    // Serialises the account's requests, so that the limits below hold.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('setup-check:' || $1, 0))", [actor.id]);
    await client.query("UPDATE vector_setup_checks SET status = 'superseded' WHERE task_id = $1 AND status IN ('queued', 'running')", [id]);
    const { rows: [count] } = await client.query<{ active: number; today: number }>(`SELECT count(*) FILTER (WHERE c.status IN ('queued', 'running') OR c.lease_until > clock_timestamp())::int AS active,
      count(*) FILTER (WHERE c.requested_at > clock_timestamp() - interval '1 day')::int AS today
      FROM vector_setup_checks c JOIN vector_competitive_tasks t ON t.id = c.task_id WHERE t.owner_id = $1`, [actor.id]);
    if (count.active >= ACTIVE) return new PilotError(429, "Two of your setup checks are still running. Wait for one to finish.", undefined, 30);
    if (count.today >= DAILY) return new PilotError(429, `An account can start ${DAILY} setup checks a day. Try again tomorrow.`, undefined, 3600);
    await client.query("INSERT INTO vector_setup_checks (id, task_id, configuration) VALUES ($1, $2, $3)", [randomUUID(), id, plan.configuration]);
    return setupState(client, id, draft, plan.configuration);
  });
  if (outcome instanceof PilotError) throw outcome;
  return outcome;
}
