import { configurationReport } from "../../../lib/competitive/config";
import { storeFromEnv } from "../../../lib/storage/store";
import { checkPostgresHealth, createPostgresPilotStore } from "../../../lib/pilot-server/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

// This route is public, so callers share one storage probe instead of each causing one.
let probe: { at: number; result: Promise<boolean> } | null = null;
function storageReady() {
  if (!probe || Date.now() - probe.at > 20_000) {
    const check = Promise.resolve(storeFromEnv()?.check()).then(() => true, () => false);
    probe = { at: Date.now(), result: Promise.race([check, new Promise<boolean>(resolve => setTimeout(() => resolve(false), 5000).unref())]) };
  }
  return probe.result;
}

/**
 * Ready when the marketplace configuration is valid, PostgreSQL answers, file storage (when configured) is writable and, in production, a verification worker
 * has reported within VECTOR_WORKER_HEARTBEAT_MAX_AGE_MS (default 2 minutes). Reports which check failed, never values.
 */
export async function GET() {
  const checks = { configuration: false, database: false, storage: false, worker: false };
  try {
    checks.configuration = configurationReport().ok;
    if (checks.configuration) checks.storage = await storageReady();
    if (process.env.DATABASE_URL) {
      await checkPostgresHealth(process.env.DATABASE_URL);
      checks.database = true;
      checks.worker = process.env.NODE_ENV !== "production"
        || await createPostgresPilotStore(process.env.DATABASE_URL).workerReady(Number(process.env.VECTOR_WORKER_HEARTBEAT_MAX_AGE_MS || 120_000));
    }
  } catch { /* The failing check stays false. */ }
  const ready = checks.configuration && checks.database && checks.storage && checks.worker;
  return Response.json({ status: ready ? "ready" : "not_ready", checks, time: new Date().toISOString() }, { status: ready ? 200 : 503, headers });
}
