import type { Metadata } from "next";
import { Suspense } from "react";
import Workspace, { WorkspaceLoading } from "@/components/vector/workspace";

export const metadata: Metadata = {
  title: "Workspace — VECTOR",
  description: "Committed software tasks, portable evidence, bounded review and confirmed settlement.",
};

export default function WorkspacePage() {
  return <Suspense fallback={<WorkspaceLoading />}><Workspace /></Suspense>;
}
