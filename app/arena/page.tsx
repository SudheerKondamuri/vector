import { redirect } from "next/navigation";
import VectorApp from "@/components/vector-app";

// Browser-only simulation (U-6 unresolved): kept because the approved landing page links to it, but never indexed.
export const metadata = { title: "Vector simulation", robots: { index: false, follow: false } };

export default async function ArenaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  if (query.view === "agents") redirect("/agents");
  if (query.view === "evidence") redirect("/escrows");
  return <VectorApp initialCreate={query.create === "1"} />;
}
