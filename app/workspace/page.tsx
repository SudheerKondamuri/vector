import type { Metadata } from "next";
import { Suspense } from "react";
import { VectorAppProvider } from "@/components/app/app-provider";
import { AppShell } from "@/components/app/app-shell";
import { WorkspaceView } from "@/components/app/workspace-view";

export const metadata: Metadata = {
  title: "Workspace — Vector",
  description: "Create immutable agreements, inspect verification evidence, adjudicate disputes, and execute settlements.",
};

export default function WorkspacePage() {
  return (
    <VectorAppProvider>
      <AppShell>
        <Suspense fallback={<div className="va-mono" style={{ padding: 24 }}>Loading workspace…</div>}>
          <WorkspaceView />
        </Suspense>
      </AppShell>
    </VectorAppProvider>
  );
}
