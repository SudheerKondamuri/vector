import { setTimeout as delay } from "node:timers/promises";
import { runCompetitiveJob } from "../lib/competitive/jobs.ts";
import { poolFor } from "../lib/pilot-server/store.ts";

const database = process.env.DATABASE_URL;
if (!database) throw new Error("DATABASE_URL is required for the competitive worker.");
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopping = true; });
try {
  do {
    try { if (!(await runCompetitiveJob(database))) await delay(750); }
    catch {
      process.stderr.write("Competitive worker could not process a job. It will retry when the lease is released.\n");
      if (process.argv.includes("--once")) { process.exitCode = 1; break; }
      await delay(1500);
    }
  } while (!stopping && !process.argv.includes("--once"));
} finally { await poolFor(database).end(); }
