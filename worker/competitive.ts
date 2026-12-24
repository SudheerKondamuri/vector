import { setTimeout as delay } from "node:timers/promises";
import { defaultEngine, jobSettings, runCompetitiveJob, workerIdentity } from "../lib/competitive/jobs.ts";
import { sweepDeadlines } from "../lib/competitive/deadlines.ts";
import { reconcileChain } from "../lib/competitive/reconcile.ts";
import { freezeEstablished, recoverOutcomes } from "../lib/competitive/review.ts";
import { poolFor } from "../lib/platform/database.ts";
import { beat } from "../lib/platform/heartbeat.ts";
import { report as reportError } from "../lib/platform/report.ts";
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
const alive = async () => beat(poolFor(database), workerId, `competitive/${committedEvaluator().version}`,
  { kind: "competitive", sandbox: process.env.VECTOR_VERIFICATION_SANDBOX || "none", ...(report.sandbox ? { boundary: await boundary() } : {}) });
const deliverEmail = async () => {
  if (!process.env.EMAIL_PROVIDER) return;
  const { sendNextEmail } = await import("../lib/production/email.ts");
  for (let sent = 0; sent < 25 && await sendNextEmail(poolFor(database)); sent++) { /* bounded per pass */ }
};
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });
const failed = (what: string) => (error: unknown) => { reportError(what, error); };
/** Everything besides evaluation. Its own loop, because checking one submission can take many minutes. */
async function housekeeping() {
  await alive().catch(failed("heartbeat"));
  await deliverEmail().catch(failed("email"));
  await sweepAccounts(poolFor(database)).catch(failed("account cleanup"));
  await sweepDeadlines(database).catch(failed("deadlines"));
  // Bounded: at most 25 tasks per pass, each scanned from its persisted cursor.
  if (process.env.VECTOR_COMPETITIVE_RPC_URL) {
    await reconcileChain(database).catch(failed("chain"));
    await freezeEstablished(poolFor(database)).catch(failed("outcomes"));
    await recoverOutcomes(poolFor(database)).catch(failed("recovered outcomes"));
  }
  if (storeFromEnv() && Date.now() - lastStorageSweep > 600_000) {
    lastStorageSweep = Date.now();
    await sweepStorage().catch(failed("file cleanup"));
  }
}
const once = process.argv.includes("--once");
async function repeat(what: string, work: () => Promise<boolean>) {
  do {
    try { if (!(await work())) await delay(750); }
    catch (error) {
      reportError(what, error); // Its lease expires, and the attempt is recorded as interrupted.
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
