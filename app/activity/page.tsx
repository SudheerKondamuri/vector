import VectorApp from "@/components/vector-app";

// Browser-only simulation (U-6 unresolved): kept because the approved landing page links to it, but never indexed.
export const metadata = { title: "Vector simulation", robots: { index: false, follow: false } };

export default function ActivityPage() {
  return <VectorApp />;
}
