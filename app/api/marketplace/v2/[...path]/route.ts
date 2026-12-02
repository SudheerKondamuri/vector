import { handleCompetitiveRequest } from "@/lib/competitive/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = handleCompetitiveRequest;
export const POST = handleCompetitiveRequest;
export const PATCH = handleCompetitiveRequest;
export const DELETE = handleCompetitiveRequest;
