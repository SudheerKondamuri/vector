/**
 * Resumable uploads. A client declares the size and SHA-256, appends fixed-size parts at an offset and completes. After an
 * interruption it reads the upload to learn the offset. No database transaction is open while bytes are written; a short
 * claim on the row keeps concurrent requests for one upload apart.
 *
 * An upload belongs to the account that opened it. Knowing a digest grants nothing: other modules accept an upload id and
 * call `completedUpload`, which checks ownership.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { PilotError, storageRetry } from "../platform/errors.ts";
import { known } from "../platform/report.ts";
import { database } from "../competitive/admission.ts";
import { transaction } from "../competitive/service.ts";
import { DIGEST, objectStore, PART_BYTES, type ObjectStore, type StoredPart } from "./store.ts";

type UploadRow = { id: string; ownerId: string; sizeBytes: number; sha256: string; state: "open" | "complete" | "rejected"; received: number; handle: string; parts: StoredPart[]; expiresAt: Date; expired: boolean };
const columns = `id, owner_id AS "ownerId", size_bytes::float8 AS "sizeBytes", sha256, state, received::float8 AS received, handle, parts, expires_at AS "expiresAt",
  (state = 'open' AND expires_at <= clock_timestamp()) AS expired`;
const missing = () => new PilotError(404, "Upload not found.");
const LIFETIME_HOURS = 24;
/** How long an upload stays with a request that gives no sign of life. Only one whose process died is waited for that long. */
const CLAIM_SECONDS = 20;
const MAX_OPEN = 10;

export interface StorageLimits { objectBytes: number; accountBytes: number }
/** Per-file and per-account limits in bytes, from the deployment or the defaults (512 MiB and 5 GiB). */
export function storageLimits(env: Record<string, string | undefined> = process.env): StorageLimits {
  const read = (name: string, fallback: number, max: number) => {
    const raw = env[name]?.trim();
    if (!raw) return fallback;
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || value < 1 || value > max) throw new Error(`${name} must be a whole number of MiB from 1 to ${max}.`);
    return value;
  };
  const mib = 1024 * 1024;
  return { objectBytes: read("VECTOR_MAX_UPLOAD_MIB", 512, 5120) * mib, accountBytes: read("VECTOR_ACCOUNT_STORAGE_MIB", 5120, 1_048_576) * mib };
}

function view(row: UploadRow) {
  return { id: row.id, state: row.expired ? "expired" : row.state, sizeBytes: row.sizeBytes, sha256: row.sha256, offset: row.received,
    partBytes: PART_BYTES, expiresAt: row.expiresAt.toISOString() };
}

async function storage<T>(operation: () => Promise<T>) {
  try { return await operation(); } catch (error) { throw known(error, "file storage", storageRetry()); }
}

export async function beginUpload(token: string, value: { sizeBytes?: unknown; sha256?: unknown }) {
  const { sizeBytes, sha256 } = value;
  const limits = storageLimits();
  if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1) throw new PilotError(400, "Give the file size in bytes. Empty files cannot be uploaded.");
  if (sizeBytes > limits.objectBytes) throw new PilotError(413, `A file can be at most ${limits.objectBytes / 1048576} MiB.`);
  if (typeof sha256 !== "string" || !DIGEST.test(sha256)) throw new PilotError(400, "Give the file's SHA-256 as 64 lowercase hexadecimal characters.");
  const store = objectStore();
  const id = randomUUID();
  // Checked before staging is opened, and again under a lock when the row is written.
  // Expired, cancelled and rejected uploads count until their bytes are really gone (swept_at).
  const quota = async (client: PoolClient, owner: string) => {
    const { rows: [usage] } = await client.query<{ open: number; bytes: number }>(`SELECT count(*) FILTER (WHERE state = 'open' AND expires_at > clock_timestamp())::int AS open,
      coalesce(sum(size_bytes) FILTER (WHERE swept_at IS NULL OR (state = 'complete' AND EXISTS (SELECT FROM vector_objects o WHERE o.sha256 = u.sha256))), 0)::float8 AS bytes
      FROM vector_uploads u WHERE owner_id = $1`, [owner]);
    if (usage.open >= MAX_OPEN) throw new PilotError(409, `Finish or cancel one of your ${MAX_OPEN} open uploads first.`, undefined, undefined, "too-many-uploads");
    if (usage.bytes + sizeBytes > limits.accountBytes) throw new PilotError(413, "This upload would exceed your account's storage allowance.", undefined, undefined, "storage-quota");
  };
  await transaction(token, (client, actor) => quota(client, actor.id), "submissions:write");
  const handle = await storage(() => store.begin(id));
  try {
    return await transaction(token, async (client, actor) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('vector-upload:' || $1, 0))", [actor.id]);
      await quota(client, actor.id);
      const { rows: [row] } = await client.query<UploadRow>(`INSERT INTO vector_uploads (id, owner_id, size_bytes, sha256, handle, expires_at)
        VALUES ($1,$2,$3,$4,$5, clock_timestamp() + make_interval(hours => $6)) RETURNING ${columns}`, [id, actor.id, sizeBytes, sha256, handle, LIFETIME_HOURS]);
      return view(row);
    }, "submissions:write");
  } catch (error) {
    await store.discard(handle).catch(() => undefined);
    throw error;
  }
}

export function readUpload(id: string, token: string) {
  return transaction(token, async (client, actor) => {
    const { rows: [row] } = await client.query<UploadRow>(`SELECT ${columns} FROM vector_uploads WHERE id = $1 AND owner_id = $2`, [id, actor.id]);
    if (!row) throw missing();
    return view(row);
  }, "submissions:write");
}

/** Takes the upload's claim, or explains why it cannot be written now. */
function claimUpload(id: string, token: string, offset: number | null) {
  return transaction(token, async (client, actor) => {
    const { rows: [row] } = await client.query<UploadRow & { claimed: number }>(`SELECT ${columns}, coalesce(ceil(extract(epoch FROM claimed_until - clock_timestamp())), 0)::int AS claimed
      FROM vector_uploads WHERE id = $1 AND owner_id = $2 FOR UPDATE`, [id, actor.id]);
    if (!row) throw missing();
    if (row.state === "complete") return { row, claim: null };
    if (row.state === "rejected") throw new PilotError(409, "The uploaded bytes did not match the declared SHA-256. Start a new upload.", undefined, undefined, "upload-rejected");
    if (row.expired) throw new PilotError(410, "This upload expired. Start a new one.", undefined, undefined, "upload-expired");
    if (row.claimed > 0) throw new PilotError(409, "Another request is writing this upload. Retry shortly.", undefined, row.claimed, "upload-busy");
    if (offset !== null && offset !== row.received) throw new PilotError(409, `The next byte expected is ${row.received}.`, { offset: String(row.received) }, undefined, "upload-offset");
    const claim = randomUUID();
    await client.query("UPDATE vector_uploads SET claim = $2, claimed_until = clock_timestamp() + make_interval(secs => $3) WHERE id = $1", [id, claim, CLAIM_SECONDS]);
    return { row, claim };
  }, "submissions:write");
}

/** Renews the claim for as long as `work` takes, and gives it back if `work` fails. */
async function holding<T>(id: string, claim: string, work: () => Promise<T>): Promise<T> {
  const renewal = setInterval(() => void database().query("UPDATE vector_uploads SET claimed_until = clock_timestamp() + make_interval(secs => $3) WHERE id = $1 AND claim = $2",
    [id, claim, CLAIM_SECONDS]).catch(() => undefined), CLAIM_SECONDS * 250);
  try { return await work(); } catch (error) {
    await database().query("UPDATE vector_uploads SET claim = NULL, claimed_until = NULL WHERE id = $1 AND claim = $2", [id, claim]).catch(() => undefined);
    throw error;
  } finally { clearInterval(renewal); }
}

export async function appendPart(id: string, token: string, offset: number, read: () => Promise<Buffer>) {
  const store = objectStore();
  const { row, claim } = await claimUpload(id, token, offset);
  if (!claim) throw new PilotError(409, "This upload is already complete.", undefined, undefined, "upload-complete");
  return holding(id, claim, async () => {
    const bytes = await read();
    const expected = Math.min(PART_BYTES, row.sizeBytes - row.received);
    if (!expected) throw new PilotError(409, "Every byte has arrived. Complete the upload.", undefined, undefined, "upload-offset");
    if (bytes.length !== expected) throw new PilotError(400, `Send exactly ${expected} bytes at offset ${row.received}.`);
    const index = row.parts.length;
    const tag = await storage(() => store.part(row.handle, index, bytes));
    const { rows: [next] } = await database().query<UploadRow>(`UPDATE vector_uploads SET received = received + $3, parts = parts || $4::jsonb, claim = NULL, claimed_until = NULL
      WHERE id = $1 AND claim = $2 RETURNING ${columns}`, [id, claim, bytes.length, JSON.stringify([{ index, tag }])]);
    if (!next) throw new PilotError(409, "This request took too long and another one continued the upload. Read its offset and resume.", undefined, 1, "upload-busy");
    return view(next);
  });
}

/** Removes the staged bytes now; if that fails the sweep does it, and until then they count towards the account's allowance. */
const clearStaging = (store: ObjectStore, row: UploadRow) => store.discard(row.handle)
  .then(() => database().query("UPDATE vector_uploads SET swept_at = clock_timestamp() WHERE id = $1", [row.id])).catch(() => undefined);

/** Assembles, measures and publishes the object. Repeating it after success returns the same result. */
export async function completeUpload(id: string, token: string) {
  const store = objectStore();
  const { row, claim } = await claimUpload(id, token, null);
  if (!claim) return view(row);
  return holding(id, claim, async () => {
    if (row.received !== row.sizeBytes) throw new PilotError(409, `${row.sizeBytes - row.received} bytes are still missing. Continue at offset ${row.received}.`, { offset: String(row.received) }, undefined, "upload-incomplete");
    const measured = await storage(() => store.finish(row.handle, row.parts));
    if (measured.sha256 !== row.sha256 || measured.sizeBytes !== row.sizeBytes) {
      await database().query("UPDATE vector_uploads SET state = 'rejected', claim = NULL, claimed_until = NULL WHERE id = $1 AND claim = $2", [id, claim]);
      await clearStaging(store, row);
      throw new PilotError(422, "The uploaded bytes do not match the declared SHA-256. Start a new upload.", undefined, undefined, "upload-rejected");
    }
    const complete = await publish(store, row.handle, measured.sha256, measured.sizeBytes, async client => {
      const { rows: [done] } = await client.query<UploadRow>(`UPDATE vector_uploads SET state = 'complete', claim = NULL, claimed_until = NULL WHERE id = $1 AND claim = $2 RETURNING ${columns}`, [id, claim]);
      if (!done) throw new PilotError(409, "Another request is completing this upload.", undefined, 2, "upload-busy");
      return done;
    });
    await clearStaging(store, row);
    return view(complete);
  });
}

/**
 * Publishes a staged object, then records it. The copy runs without a database connection. The sweep cannot remove the object
 * in between: it spares every digest with a recent upload, and this upload is younger than that window.
 */
async function publish<T>(store: ObjectStore, handle: string, sha256: string, sizeBytes: number, record: (client: PoolClient) => Promise<T>) {
  await storage(() => store.promote(handle, sha256));
  const client = await database().connect();
  try {
    await client.query("BEGIN");
    await lockObject(client, sha256);
    await client.query("INSERT INTO vector_objects (sha256, size_bytes) VALUES ($1, $2) ON CONFLICT DO NOTHING", [sha256, sizeBytes]);
    const result = await record(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw known(error, "file record", new PilotError(503, "The file could not be recorded. Retry the request.", undefined, 2, "storage-unavailable"));
  } finally { client.release(); }
}

export const lockObject = (client: PoolClient, sha256: string) => client.query("SELECT pg_advisory_xact_lock(hashtextextended('vector-object:' || $1, 0))", [sha256]);

export async function cancelUpload(id: string, token: string) {
  const { row, claim } = await claimUpload(id, token, null);
  if (!claim) throw new PilotError(409, "A complete upload cannot be cancelled.", undefined, undefined, "upload-complete");
  // Expiring it lets the sweep remove the staging area even if this process stops now.
  await database().query("UPDATE vector_uploads SET expires_at = clock_timestamp(), claim = NULL, claimed_until = NULL WHERE id = $1 AND claim = $2", [id, claim]);
  await clearStaging(objectStore(), row);
  return { cancelled: true };
}

/** A complete upload of this account, for a module about to refer to its object. Locks the object against the sweep. */
export async function completedUpload(client: PoolClient, id: unknown, ownerId: string) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) throw new PilotError(400, "Name a completed upload.");
  const { rows: [row] } = await client.query<{ sha256: string; sizeBytes: number; state: string }>(`SELECT sha256, size_bytes::float8 AS "sizeBytes", state FROM vector_uploads WHERE id = $1 AND owner_id = $2`, [id, ownerId]);
  if (!row) throw missing();
  if (row.state !== "complete") throw new PilotError(409, "Complete the upload before using it.", undefined, undefined, "upload-incomplete");
  await lockObject(client, row.sha256);
  if (!(await client.query("SELECT FROM vector_objects WHERE sha256 = $1", [row.sha256])).rowCount) throw new PilotError(410, "The uploaded file was unused for too long and was removed. Upload it again.", undefined, undefined, "upload-expired");
  return { sha256: row.sha256, sizeBytes: row.sizeBytes };
}

/** Conditions that hold while an object ($1) is still referred to. Every table with a reference is listed here, and has a foreign key as well. */
export const OBJECT_REFERENCES: string[] = [
  "EXISTS (SELECT FROM vector_snapshots WHERE object_sha256 = $1)",
  "EXISTS (SELECT FROM vector_task_materials WHERE object_sha256 = $1)",
  "EXISTS (SELECT FROM vector_competitive_artifacts WHERE object_sha256 = $1)",
];

/**
 * Removes staging areas of finished or expired uploads, then objects that nothing refers to. An unreferenced object is kept
 * for a grace period, because an upload is completed before the task or submission that will use it.
 */
export async function sweepStorage(graceHours = LIFETIME_HOURS + 1, limit = 200) {
  const store = objectStore();
  const pool = database();
  let staging = 0;
  let objects = 0;
  const { rows: stale } = await pool.query<{ id: string; handle: string }>(`SELECT id, handle FROM vector_uploads WHERE swept_at IS NULL
    AND (state <> 'open' OR expires_at <= clock_timestamp()) AND (claimed_until IS NULL OR claimed_until <= clock_timestamp()) ORDER BY expires_at LIMIT $1`, [limit]);
  for (const upload of stale) {
    await store.discard(upload.handle);
    await pool.query("UPDATE vector_uploads SET swept_at = clock_timestamp() WHERE id = $1", [upload.id]);
    staging++;
  }
  // Snapshots that no task or submission uses release their archive.
  await pool.query(`DELETE FROM vector_snapshots WHERE id IN (SELECT s.id FROM vector_snapshots s WHERE s.created_at < clock_timestamp() - make_interval(hours => $1)
    AND NOT EXISTS (SELECT FROM vector_task_materials m WHERE m.snapshot_id = s.id) AND NOT EXISTS (SELECT FROM vector_competitive_artifacts a WHERE a.snapshot_id = s.id) ORDER BY s.created_at LIMIT $2)`, [graceHours, limit]);
  const { rows: old } = await pool.query<{ sha256: string }>(`SELECT o.sha256 FROM vector_objects o WHERE o.created_at < clock_timestamp() - make_interval(hours => $1)
    AND NOT EXISTS (SELECT FROM vector_uploads u WHERE u.sha256 = o.sha256 AND u.created_at > clock_timestamp() - make_interval(hours => $1))
    ${OBJECT_REFERENCES.map(query => `AND NOT ${query.replaceAll("$1", "o.sha256")}`).join(" ")} ORDER BY o.created_at LIMIT $2`, [graceHours, limit]);
  for (const { sha256 } of old) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockObject(client, sha256);
      // Checked again under the lock: a reference may have been added since the list was read.
      const used = OBJECT_REFERENCES.length ? (await client.query<{ used: boolean }>(`SELECT (${OBJECT_REFERENCES.join(" OR ")}) AS used`, [sha256])).rows[0].used : false;
      const recent = (await client.query(`SELECT FROM vector_uploads WHERE sha256 = $1 AND created_at > clock_timestamp() - make_interval(hours => $2)`, [sha256, graceHours])).rowCount;
      if (!used && !recent) {
        await client.query("DELETE FROM vector_objects WHERE sha256 = $1", [sha256]);
        await store.remove(sha256);
        objects++;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
  return { staging, objects };
}
