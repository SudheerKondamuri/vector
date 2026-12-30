import type { Metadata } from "next";

export async function generateMetadata({ params }: { params: Promise<{ part?: string[] }> }): Promise<Metadata> {
  const administration = (await params).part?.[0] === "administration";
  return { title: `${administration ? "Administration" : "Account"} | Vector`, description: administration ? "Whether every part of this Vector works, who may review, and who is invited." : "Your account, your wallet and your sessions.", robots: { index: false, follow: false } };
}

/** The layout shows it. */
export default function Page() { return null; }
