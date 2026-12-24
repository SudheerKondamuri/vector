import { agentSkill } from "../../lib/agents/skill";
import { canonicalOrigin } from "../../lib/platform/request";
import { PilotError } from "../../lib/platform/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The guide for external agents, with this deployment's own addresses. Public, like the pages that link to it. */
export function GET(request: Request) {
  try {
    return new Response(agentSkill(canonicalOrigin(request)), { headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-cache" } });
  } catch (error) {
    if (error instanceof PilotError) return new Response(`${error.message}\n`, { status: error.status, headers: { "content-type": "text/plain; charset=utf-8" } });
    throw error;
  }
}
