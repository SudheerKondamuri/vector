/**
 * Reading open tasks without an account. A visitor sees what a signed-in account sees before taking part: the brief, the
 * agreement's terms and what the materials look like. Files, manifests and everything about participants need an account.
 *
 * It reads only what the worker last recorded about the chain, so a visitor can never cause a chain request. A task whose
 * funding was not confirmed, or whose deadline has passed on the chain, is not shown.
 */
import type { PoolClient } from "pg";
import { PilotError, unavailable } from "../platform/errors.ts";
import { known } from "../platform/report.ts";
import { publicBrowsing } from "../platform/request.ts";
import { admitVisitor, database } from "./admission.ts";
import { discoveryFilter, discoveryOrder, participantActions, projection, sponsorRecord, type DiscoveryQuery, type Reservation, type ReservationEligibility } from "./marketplace.ts";
import { marketColumns, marketTables, type MarketTask } from "./funding.ts";
import { participationLimits } from "./policies.ts";
import { lifecycleColumns, lifecycleOf, type LifecycleRow } from "./status.ts";
import { capabilityList } from "../verification/adapters.ts";
import { checkEnvironmentNames, sandboxConfigured } from "../verification/profile.ts";

/** What this deployment can check, and whether its open tasks can be read without an account. */
export function capabilities() {
  return { adapters: capabilityList(sandboxConfigured()), environments: checkEnvironmentNames(), publicBrowsing: publicBrowsing() };
}

export async function browseCapabilities(source: string | null) {
  await admitVisitor(source);
  return capabilities();
}

type Row = MarketTask & LifecycleRow;

/**
 * The materials by name, size and number of files. A digest or a source would let a visitor confirm a guess about files that need
 * an account, so neither is sent.
 */
async function visitorView(client: PoolClient, task: Row) {
  const { materials, ...rest } = await projection(client, task, task.escrowStatus);
  return { ...rest, continues: null, materials: materials && materials.map(({ id, kind, name, sizeBytes, repository }) =>
    ({ id, kind, name, sizeBytes, repository: repository && { fileCount: repository.fileCount } })) };
}
const recordedOpen = "(SELECT o.status FROM vector_competitive_chain_observations o WHERE o.task_id = t.id ORDER BY o.id DESC LIMIT 1) = 1";
const isOpen = (row: Row) => lifecycleOf(row).phase === "open";

/** Everything in one read-only transaction, so that a page is consistent and cannot write. */
async function reading<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await database().connect().catch((error: unknown) => { throw known(error, "public tasks", unavailable()); });
  try {
    await client.query("BEGIN READ ONLY");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw known(error, "public tasks", unavailable());
  } finally { client.release(); }
}

export async function browseTasks(source: string | null, query: DiscoveryQuery) {
  await admitVisitor(source);
  const { where, values } = discoveryFilter(query);
  return reading(async client => {
    const { rows } = await client.query<Row>(`SELECT ${marketColumns}, ${lifecycleColumns} FROM ${marketTables} WHERE ${[...where, recordedOpen].join(" AND ")}
      ORDER BY ${discoveryOrder[query.sort]} LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, query.limit + 1, query.offset]);
    const tasks = [];
    for (const row of rows.slice(0, query.limit)) if (isOpen(row)) tasks.push({ ...(await visitorView(client, row)), role: null });
    return { tasks, nextCursor: rows.length > query.limit && query.offset + query.limit <= 9999 ? `o${query.offset + query.limit}` : null };
  });
}

export async function browseTask(source: string | null, id: string) {
  await admitVisitor(source);
  return reading(async client => {
    const { rows: [row] } = await client.query<Row>(`SELECT ${marketColumns}, ${lifecycleColumns} FROM ${marketTables} WHERE t.id = $1 AND t.state = 'committed' AND ${recordedOpen}`, [id]);
    if (!row || !isOpen(row)) throw new PilotError(404, "This task is not open, or does not exist. Sign in to see the tasks you take part in.");
    const assigned = participationLimits(row.policies).mode === "assigned";
    const eligibility: ReservationEligibility = { role: "participant", canReserve: false, reason: "sign-in", message: assigned ? "Sign in to send the sponsor a proposal." : "Sign in to take part." };
    return { task: { ...await visitorView(client, row), sponsorRecord: await sponsorRecord(client, row) }, lifecycle: lifecycleOf(row), reservation: null as Reservation | null, eligibility, actions: participantActions(row, null, eligibility) };
  });
}
