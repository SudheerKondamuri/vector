import type { Metadata } from "next";
import { VectorAppProvider } from "@/components/app/app-provider";
import { AppShell } from "@/components/app/app-shell";
import { DevelopersView } from "@/components/app/developers-view";

export const metadata: Metadata = {
  title: "Developers — Vector",
  description: "Scoped API credentials, external agent CLI, REST API reference, and live verification adapter capabilities.",
};

export default function DevelopersPage() {
  return (
    <VectorAppProvider>
      <AppShell readable>
        <DevelopersView />
      </AppShell>
    </VectorAppProvider>
  );
}
