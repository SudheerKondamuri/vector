import { setTimeout as delay } from "node:timers/promises";
import { defaultEngine, runCompetitiveJob, workerIdentity } from "../lib/competitive/jobs.ts";
import { sweepDeadlines } from "../lib/competitive/deadlines.ts";
import { reconcileChain } from "../lib/competitive/reconcile.ts";
import { poolFor } from "../lib/platform/database.ts";

import { configurationReport } from "../lib/competitive/config.ts";

const report = configurationReport();
if (process.argv.includes("--check-config") || !report.ok) {
  for (const line of report.problems) process.stderr.write(`Configuration problem: ${line}\n`);
  for (const line of report.notes) process.stdout.write(`Note: ${line}\n`);
  if (report.ok) process.stdout.write("Competitive configuration is valid.\n");
  process.exit(report.ok ? 0 : 1);
}
// Measure the evaluator modules this process has loaded, so later attempts can refuse if the files change under it.
await defaultEngine();
const database = process.env.DATABASE_URL!;
const workerId = workerIdentity();
let stopping = false;
let lastSweep = 0;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });
try {
  do {
    try {
      if (Date.now() - lastSweep > 15_000) {
        lastSweep = Date.now();
        await sweepDeadlines(database);
        // Bounded: at most 25 tasks per pass, each scanned from its persisted cursor.
        if (process.env.VECTOR_COMPETITIVE_RPC_URL) await reconcileChain(database).catch(error => process.stderr.write(`Chain reconciliation pass failed (${(error as Error).message.slice(0, 200)}).\n`));
      }
      if (!(await runCompetitiveJob(database, { workerId }))) await delay(750);
    } catch (error) {
      process.stderr.write(`Competitive worker ${workerId} could not process a job (${(error as Error).message.slice(0, 200)}). Its lease will expire and the attempt will be recorded as interrupted.\n`);
      if (process.argv.includes("--once")) { process.exitCode = 1; break; }
      await delay(1500);
    }
  } while (!stopping && !process.argv.includes("--once"));
} finally { await poolFor(database).end(); }
