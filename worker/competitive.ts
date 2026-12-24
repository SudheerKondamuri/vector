import { setTimeout as delay } from "node:timers/promises";
import { defaultEngine, jobSettings, runCompetitiveJob, workerIdentity } from "../lib/competitive/jobs.ts";
import { sweepDeadlines } from "../lib/competitive/deadlines.ts";
import { reconcileChain } from "../lib/competitive/reconcile.ts";
import { freezeEstablished } from "../lib/competitive/review.ts";
import { poolFor } from "../lib/platform/database.ts";
import { sweepAccounts } from "../lib/pilot-server/accounts.ts";
import { committedEvaluator } from "../lib/verification/evaluator.ts";
import { sandboxSource } from "../lib/sandbox/select.ts";
import { storeFromEnv } from "../lib/storage/store.ts";
import { sweepStorage } from "../lib/storage/uploads.ts";
import { runSetupCheck } from "../lib/work/setup.ts";

import { configurationReport } from "../lib/competitive/config.ts";

const report = configurationReport();
if (process.argv.includes("--check-config") || !report.ok) {
  for (const line of report.problems) process.stderr.write(`Configuration problem: ${line}\n`);
  for (const line of report.notes) process.stdout.write(`Note: ${line}\n`);
  if (report.ok) process.stdout.write("Competitive configuration is valid.\n");
  process.exit(report.ok ? 0 : 1);
}
// Measure the evaluator modules this process has loaded, so later attempts can refuse if the files change under it.
const engine = await defaultEngine();
const database = process.env.DATABASE_URL!;
const workerId = workerIdentity();
let stopping = false;
let lastStorageSweep = 0;
// Readiness (/api/ready) needs a recent heartbeat; account emails (invitations, verification, password reset) are
// queued by the web process and delivered here (EMAIL_PROVIDER log records them without content).
const boundary = sandboxSource().boundary;
const beat = async () => poolFor(database).query(`INSERT INTO vector_worker_heartbeats (worker_id, version, last_seen_at, capabilities) VALUES ($1, $2, NOW(), $3::jsonb)
  ON CONFLICT (worker_id) DO UPDATE SET version = EXCLUDED.version, last_seen_at = NOW(), capabilities = EXCLUDED.capabilities`,
  [workerId, `competitive/${committedEvaluator().version}`, JSON.stringify({ kind: "competitive", sandbox: process.env.VECTOR_VERIFICATION_SANDBOX || "none",
    ...(report.sandbox ? { boundary: await boundary() } : {}) })]);
const deliverEmail = async () => {
  if (!process.env.EMAIL_PROVIDER) return;
  const { sendNextEmail } = await import("../lib/production/email.ts");
  for (let sent = 0; sent < 25 && await sendNextEmail(poolFor(database)); sent++) { /* bounded per pass */ }
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });
const failed = (what: string) => (error: unknown) => { process.stderr.write(`${what} failed (${(error as Error).message.slice(0, 200)}).\n`); };
/** Everything besides evaluation. Its own loop, because checking one submission can take many minutes. */
async function housekeeping() {
  await beat().catch(failed("Worker heartbeat"));
  await deliverEmail().catch(failed("Email delivery pass"));
  await sweepAccounts(poolFor(database)).catch(failed("Account cleanup"));
  await sweepDeadlines(database).catch(failed("Deadline pass"));
  // Bounded: at most 25 tasks per pass, each scanned from its persisted cursor.
  if (process.env.VECTOR_COMPETITIVE_RPC_URL) {
    await reconcileChain(database).catch(failed("Chain reconciliation pass"));
    await freezeEstablished(poolFor(database)).catch(failed("Outcome pass"));
  }
  if (storeFromEnv() && Date.now() - lastStorageSweep > 600_000) {
    lastStorageSweep = Date.now();
    await sweepStorage().catch(failed("Storage cleanup"));
  }
}
const once = process.argv.includes("--once");
async function repeat(what: string, work: () => Promise<boolean>) {
  do {
    try { if (!(await work())) await delay(750); }
    catch (error) {
      process.stderr.write(`Competitive worker ${workerId} could not process a ${what} (${(error as Error).message.slice(0, 200)}). Its lease will expire and the attempt will be recorded as interrupted.\n`);
      if (once) process.exitCode = 1;
      else await delay(1500);
    }
  } while (!stopping && !once);
}
try {
  await housekeeping();
  let evaluating = !once;
  const upkeep = (async () => { while (evaluating) { for (let waited = 0; waited < 15_000 && evaluating; waited += 500) await delay(500); if (evaluating) await housekeeping(); } })();
  await Promise.all([
    repeat("job", () => runCompetitiveJob(database, { workerId })),
    // In a loop of their own, so that a sponsor's long check never holds up a submission.
    ...(report.sandbox ? [repeat("setup check", () => runSetupCheck(poolFor(database), { launcher: engine.launcher!, profile: engine.profile(), leaseSeconds: jobSettings().leaseSeconds }))] : []),
  ]);
  evaluating = false;
  await upkeep;
} finally { await poolFor(database).end(); }
