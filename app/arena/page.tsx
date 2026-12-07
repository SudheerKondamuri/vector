import { redirect } from "next/navigation";

export const metadata = { title: "Vector — Redirecting", robots: { index: false, follow: false } };

export default async function ArenaPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  if (query.create === "1") redirect("/workspace?create=1");
  redirect("/explore");
}
