#!/usr/bin/env node
/**
 * Operator tool for chain reconciliation cursors (migration 012).
 *
 *   node scripts/competitive-cursor.mjs --status                 Lists cursors that are stopped or incomplete.
 *   node scripts/competitive-cursor.mjs --rewind TASK_ID BLOCK   Restarts a stopped cursor from BLOCK.
 *
 * A cursor stops with `reorg-detected` when the block it last scanned is no longer canonical. Rewinding clears the anchor
 * so the next pass rescans from BLOCK. Receipts are immutable evidence and are never deleted: if any receipt was recorded
 * at or above BLOCK, the rewind is refused so that an operator first investigates whether that receipt was orphaned.
 * Requires DATABASE_URL. Prints no connection details.
 */
import pg from "pg";

const [mode, taskId, block] = process.argv.slice(2);
const usage = "Usage: node scripts/competitive-cursor.mjs --status | --rewind TASK_ID BLOCK\n";
if (!process.env.DATABASE_URL || !["--status", "--rewind"].includes(mode)) { process.stderr.write(usage); process.exit(2); }
if (mode === "--rewind" && (!/^[0-9a-f-]{36}$/.test(taskId ?? "") || !/^\d{1,18}$/.test(block ?? ""))) { process.stderr.write(usage); process.exit(2); }

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  if (mode === "--status") {
    const { rows } = await client.query(`SELECT task_id AS "taskId", next_block::text AS "nextBlock", complete, last_error AS "lastError", updated_at AS "updatedAt"
      FROM vector_competitive_chain_cursors WHERE NOT complete OR last_error IS NOT NULL ORDER BY updated_at LIMIT 200`);
    process.stdout.write(`${JSON.stringify({ cursors: rows }, null, 2)}\n`);
  } else {
    await client.query("BEGIN");
    const { rows: [cursor] } = await client.query("SELECT next_block::text, last_error FROM vector_competitive_chain_cursors WHERE task_id = $1 FOR UPDATE", [taskId]);
    if (!cursor) throw new Error("No cursor exists for that task.");
    const { rows: [{ later }] } = await client.query("SELECT count(*)::int AS later FROM vector_competitive_settlement_receipts WHERE task_id = $1 AND block_number >= $2", [taskId, block]);
    if (later) throw new Error(`${later} receipt(s) were recorded at or above block ${block}. Investigate them before rewinding; receipts are never deleted.`);
    await client.query(`UPDATE vector_competitive_chain_cursors SET next_block = $2, anchor_hash = NULL, complete = false, last_error = NULL,
      updated_at = clock_timestamp() WHERE task_id = $1`, [taskId, block]);
    await client.query("COMMIT");
    process.stdout.write(`${JSON.stringify({ taskId, rewoundFrom: cursor.next_block, nextBlock: block, previousError: cursor.last_error })}\n`);
  }
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  process.stderr.write(`${error instanceof Error ? error.message : "Cursor operation failed."}\n`);
  process.exitCode = 1;
} finally { await client.end(); }
