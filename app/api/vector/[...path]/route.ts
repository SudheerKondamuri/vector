import { handleVectorRequest } from "../../../../lib/vector/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = handleVectorRequest;
export const POST = handleVectorRequest;
export const PATCH = handleVectorRequest;
export const DELETE = handleVectorRequest;
export const PUT = handleVectorRequest;
