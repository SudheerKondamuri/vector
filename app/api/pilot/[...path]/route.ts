import { handlePilotRequest } from "../../../../lib/pilot-server/http";

import { validateRuntime } from "../../../../lib/vector/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Only the established account API is part of the current product. Historical
// sponsor-controlled marketplace and settlement routes must not accept writes.
async function handle(request: Request) {
  try { validateRuntime(); } catch { return Response.json({ error: "Application configuration is incomplete." }, { status: 503 }); }
  const path = new URL(request.url).pathname;
  if (path !== "/api/pilot/auth" && !path.startsWith("/api/pilot/auth/")) return Response.json({ error: "This legacy endpoint has been retired. Use /api/vector.", code: "legacy_endpoint_retired" }, { status: 410, headers: { "cache-control": "no-store" } });
  return handlePilotRequest(request, process.env.VECTOR_INVITE_ONLY !== "false");
}
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
export const PUT = handle;
