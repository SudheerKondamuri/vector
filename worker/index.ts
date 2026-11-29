import { randomUUID } from "node:crypto";
import { drainOneOutbox } from "../lib/production/email.ts";
import { getPilotStore } from "../lib/pilot-server/store.ts";
import { processVectorJob } from "../lib/vector/jobs.ts";
import { synchronizeTask } from "../lib/vector/chain.ts";
import { protocol } from "../lib/vector/service.ts";
import { validateRuntime } from "../lib/vector/runtime.ts";

validateRuntime();
// JSON storage coordinates one process; a separate worker must use PostgreSQL.
if (!process.env.DATABASE_URL || process.env.VECTOR_STORAGE === "json") throw new Error("The worker requires PostgreSQL. Configure DATABASE_URL and VECTOR_STORAGE=postgres.");
const workerId = process.env.WORKER_ID || `worker-${randomUUID()}`;
const once = process.argv.includes("--once");
let stopping = false;
process.on("SIGTERM", () => { stopping = true; }); process.on("SIGINT", () => { stopping = true; });
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const warn = (event: string) => process.stderr.write(`${JSON.stringify({ event, time: new Date().toISOString() })}\n`);
async function heartbeat() {
  const store = getPilotStore();
  if ("postgres" in store) await store.heartbeat(workerId, "vector-worker/0.3.0", { verifier: "restricted-reference", email: process.env.EMAIL_PROVIDER || "log" });
}
let cursor = 0;
async function reconcileBatch() {
  const tasks = protocol(await getPilotStore().read()).tasks;
  // Rotate through all records, including terminal ones, so a later reorg can
  // invalidate prior settlement without a browser needing to revisit the task.
  if (!tasks.length) return;
  for (let i = 0; i < Math.min(5, tasks.length) && !stopping; i++) { await synchronizeTask(tasks[cursor % tasks.length].id, undefined, true); cursor++; }
}
async function run() {
  const active = new Set<Promise<void>>(); const timers: ReturnType<typeof setInterval>[] = [];
  const schedule = (operation: () => Promise<unknown>, milliseconds: number, failure: string) => {
    let running = false;
    const tick = () => {
      if (running || stopping) return; running = true;
      const pending = operation().then(() => undefined).catch(() => { warn(failure); }).finally(() => { running = false; active.delete(pending); });
      active.add(pending);
    };
    tick(); timers.push(setInterval(tick, milliseconds));
  };
  await heartbeat();
  if (once) { await reconcileBatch(); await drainOneOutbox(workerId); }
  else {
    // Heartbeat and email cannot be starved by an unavailable RPC or bounded run.
    schedule(heartbeat, 15_000, "heartbeat-failed");
    schedule(reconcileBatch, 15_000, "reconciliation-failed");
    schedule(() => drainOneOutbox(workerId), 1000, "email-delivery-failed");
  }
  try {
    do {
      let didWork = false;
      try { didWork = await processVectorJob(workerId); } catch { warn("verification-worker-failed"); }
      if (once) break;
      if (!didWork) await pause(1000);
    } while (!stopping);
  } finally {
    stopping = true; timers.forEach(clearInterval); await Promise.allSettled([...active]);
    const store = getPilotStore(); if ("postgres" in store) await store.close();
  }
}
run().catch(() => { warn("worker-stopped"); process.exitCode = 1; });
