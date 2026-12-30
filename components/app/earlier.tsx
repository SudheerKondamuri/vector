"use client";

import { Suspense, useEffect } from "react";
import { pageOf, type Page } from "@/lib/app-data/pages";
import { useVectorApp } from "./app-provider";
import { AppShell } from "./app-shell";
import { DevelopersView } from "./developers-view";
import { ExploreView } from "./explore-view";
import { go } from "./route";
import { WorkspaceView } from "./workspace-view";

/**
 * The interface from before, for the pages whose new form is not built yet. This file goes away with the last of them, and with it every
 * file that only it uses.
 */
const BUILT: Page[] = ["entry", "workspace", "agreement", "draft"];
export const isBuilt = (address: string) => { const page = pageOf(address.split(/[?#]/)[0]); return page === null || BUILT.includes(page); };

/** Where the page of a new address is for now. Null when it is at the same address. */
export const earlierAddress = (path: string): string | null => ({ money: "/workspace?view=accepted", account: "/workspace?view=profile", onboarding: "/workspace" } as Partial<Record<Page, string>>)[pageOf(path)!] ?? null;

export function Earlier({ path }: { path: string }) {
  const { entering, enter } = useVectorApp();
  useEffect(() => { if (entering) { const mode = entering; enter(null); go(`/auth/${mode === "register" ? "register" : "sign-in"}?next=${encodeURIComponent(path)}`, "none"); } }, [entering, enter, path]);
  return <Suspense fallback={null}><AppShell readable={path !== "/workspace"}>{path === "/explore" ? <ExploreView /> : path === "/developers" ? <DevelopersView /> : <WorkspaceView />}</AppShell></Suspense>;
}
