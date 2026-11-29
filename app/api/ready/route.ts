import { getPilotStore } from "../../../lib/pilot-server/store";
import { validateRuntime } from "../../../lib/vector/runtime";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const config = validateRuntime(); const store = getPilotStore();
    if ("postgres" in store) { await store.health(); if (!await store.workerReady(120_000)) throw new Error("Worker heartbeat stale"); }
    else await store.read();
    return Response.json({ status: "ready", storage: "postgres" in store ? "postgres" : "development-json", chainConfigured: config.configured, time: new Date().toISOString() }, { headers: { "cache-control": "no-store" } });
  } catch { return Response.json({ status: "not_ready" }, { status: 503, headers: { "cache-control": "no-store" } }); }
}
