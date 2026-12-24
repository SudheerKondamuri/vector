#!/usr/bin/env node
/**
 * Run this once after the database was restored from a backup, when the migrations have run and before Vector starts again.
 * scripts/restore-host.sh does it.
 *
 *   docker compose run --rm --no-deps -T web node scripts/after-restore.mjs
 *
 * It notes the time whose records are missing. Outcomes announced on chain in that time are then not cancelled as foreign, and
 * everybody is told to check what they did. It also ends what may have ended after the backup already: every session, every wallet
 * change that still waits, and every unfinished upload, because its first parts are not in the backup.
 */
import { poolFor } from "../lib/platform/database.ts";

if (!process.env.DATABASE_URL) { process.stderr.write("DATABASE_URL is required.\n"); process.exit(2); }
const pool = poolFor(process.env.DATABASE_URL);
const client = await pool.connect().catch(error => { process.stderr.write(`The database cannot be reached: ${error.message}\n`); process.exit(1); });
try {
  await client.query("BEGIN");
  const { rows: [noted] } = await client.query(`INSERT INTO vector_restores (records_until, chain_id, chain_known_until)
    SELECT least(greatest((SELECT max(last_seen_at) FROM vector_worker_heartbeats), clock.observed_at), statement_timestamp()), clock.chain_id, clock.head_timestamp
    FROM (SELECT) one LEFT JOIN LATERAL (SELECT chain_id, head_timestamp, observed_at FROM vector_competitive_chain_clock ORDER BY observed_at DESC LIMIT 1) clock ON true
    RETURNING records_until`);
  const sessions = await client.query("DELETE FROM vector_account_sessions");
  const changes = await client.query("UPDATE vector_wallet_changes SET cancelled_at = clock_timestamp() WHERE cancelled_at IS NULL AND effective_at > clock_timestamp()");
  const uploads = await client.query("UPDATE vector_uploads SET expires_at = clock_timestamp() WHERE state = 'open' AND expires_at > clock_timestamp()");
  await client.query("COMMIT");
  process.stdout.write(`${JSON.stringify({ recordsUntil: noted.records_until.toISOString(), sessionsEnded: sessions.rowCount, walletChangesCancelled: changes.rowCount, uploadsEnded: uploads.rowCount })}\n`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  process.stderr.write(`Nothing was changed: ${error.message}\n`);
  process.exitCode = 1;
} finally { client.release(); await pool.end(); }
