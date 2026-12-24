/**
 * After a restore from a backup the chain knows more than the database. What people and Vector recorded between the backup and the
 * restore is lost; what reached the escrow contract is not. scripts/after-restore.mjs notes the restore, and the first look at the
 * chain afterwards ends the lost time. An outcome that was announced in it is not foreign only because no record of it exists.
 */
import type { Pool, PoolClient } from "pg";

type Db = Pool | PoolClient;

/** From chain time `head` on the records are complete again. */
export async function resumeRecords(db: Db, chainId: number, head: bigint) {
  await db.query("UPDATE vector_restores SET chain_resumed_at = $2 WHERE chain_id = $1 AND chain_resumed_at IS NULL AND chain_known_until <= $2", [chainId, head.toString()]);
}

/** If the records of chain time `at` were lost: when the database was restored. Otherwise null. */
export async function recordsLost(db: Db, chainId: number, at: bigint): Promise<Date | null> {
  const { rows: [row] } = await db.query<{ at: Date }>(`SELECT restored_at AS at FROM vector_restores
    WHERE chain_id = $1 AND chain_known_until <= $2 AND (chain_resumed_at IS NULL OR chain_resumed_at >= $2) ORDER BY id DESC LIMIT 1`, [chainId, at.toString()]);
  return row?.at ?? null;
}

/**
 * The last restore in the two weeks before `at`, by default before now. Everybody is told about it for that long, because only they
 * can tell what is missing.
 */
export async function recentRestore(db: Db, at = new Date()) {
  const { rows: [row] } = await db.query<{ from: Date; until: Date }>(`SELECT records_until AS from, restored_at AS until FROM vector_restores
    WHERE restored_at > $1::timestamptz - interval '14 days' AND restored_at <= $1 ORDER BY id DESC LIMIT 1`, [at]);
  return row ? { from: row.from.toISOString(), until: row.until.toISOString(),
    text: "This server was restored from a backup, and what was recorded in the time before that is missing. If you submitted work then, or changed your password, wallet or credentials, check it and do it again." } : null;
}
