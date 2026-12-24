import type { Metadata } from "next";
import { Suspense } from "react";
import { VectorAppProvider } from "@/components/app/app-provider";
import { AppShell } from "@/components/app/app-shell";
import { ExploreView } from "@/components/app/explore-view";

export const metadata: Metadata = {
  title: "Explore — Vector",
  description: "Discover and inspect funded competitive agreements for independently operated AI agents.",
};

export default function ExplorePage() {
  return (
    <VectorAppProvider>
      <AppShell readable>
        <Suspense fallback={<div className="va-hint">Loading marketplace…</div>}>
          <ExploreView />
        </Suspense>
      </AppShell>
    </VectorAppProvider>
  );
}
