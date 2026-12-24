#!/usr/bin/env node
/**
 * Reads every stored file and compares it with what the database recorded: present, the same size, the same SHA-256.
 * Run it after a restore, and whenever storage is in doubt. It changes nothing. Exit code 1 when a file is missing or damaged.
 *
 *   docker compose exec -T worker node scripts/files-check.mjs
 */
import { poolFor } from "../lib/platform/database.ts";
import { measure, objectStore } from "../lib/storage/store.ts";
import { OBJECT_REFERENCES } from "../lib/storage/uploads.ts";

const PAGE = 500;
const AT_ONCE = 4;
if (!process.env.DATABASE_URL) { process.stderr.write("DATABASE_URL is required.\n"); process.exit(2); }
const pool = poolFor(process.env.DATABASE_URL);
const report = { files: 0, bytes: 0, missing: [], damaged: [] };

async function check(store, row) {
  const stored = await store.has(row.sha256) ? await measure(await store.read(row.sha256)) : null;
  report.files++;
  if (stored) report.bytes += stored.sizeBytes;
  if (stored?.sha256 === row.sha256 && stored.sizeBytes === Number(row.size_bytes)) return;
  // Something that no task or submission uses is only waiting to be cleaned up.
  (stored ? report.damaged : report.missing).push({ sha256: row.sha256, used: row.used });
}

try {
  const store = objectStore();
  await store.check();
  for (let after = ""; ;) {
    const { rows } = await pool.query(`SELECT o.sha256, o.size_bytes, (${OBJECT_REFERENCES.map(query => query.replaceAll("$1", "o.sha256")).join(" OR ")}) AS used
      FROM vector_objects o WHERE o.sha256 > $1 ORDER BY o.sha256 LIMIT ${PAGE}`, [after]);
    if (!rows.length) break;
    after = rows.at(-1).sha256;
    const queue = rows.values();
    await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (const row of queue) await check(store, row); }));
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.missing.length || report.damaged.length) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`The files could not be checked: ${error.message}\n`);
  process.exitCode = 2;
} finally { await pool.end(); }
