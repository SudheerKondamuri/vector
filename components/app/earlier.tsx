"use client";

import { Suspense, useEffect } from "react";
import type { Lists } from "@/lib/app-data/board";
import { known } from "@/lib/app-data/live";
import { pageOf, type Page } from "@/lib/app-data/pages";
import { useVectorApp } from "./app-provider";
import { AppShell } from "./app-shell";
import { DevelopersView } from "./developers-view";
import { ExploreView } from "./explore-view";
import { LISTS } from "./lists";
import { go } from "./route";
import { WorkspaceView } from "./workspace-view";

/**
 * The interface from before, for the pages whose new form is not built yet. This file goes away with the last of them, and with it every
 * file that only it uses.
 */
const BUILT: Page[] = ["entry", "workspace", "agreement"];
/** Where an agreement is written and paid in for now. */
export const draftAddress = (id: string) => `/workspace?view=compose&task=${encodeURIComponent(id)}`;
export const isBuilt = (address: string) => { const page = pageOf(address.split(/[?#]/)[0]); return page === null || BUILT.includes(page); };

const TABS: Record<string, string> = { terms: "task", work: "proposals", checks: "evidence", decision: "review", objections: "review", payout: "settlement" };
/** Where the page of a new address is for now. Null when it is at the same address. */
export function earlierAddress(path: string): string | null {
  const page = pageOf(path), [, id, stage] = path.split("/").filter(Boolean), to = (view: string) => `/workspace?view=${view}`;
  if (page === "agreement") {
    const lists = known<Lists>(LISTS), task = `task=${encodeURIComponent(id)}`, own = lists?.tasks.find(each => each.id === id);
    if (own?.state === "draft") return `${to("compose")}&${task}`;
    if (own || lists?.reservations.some(each => each.taskId === id) || lists?.appointments.some(each => each.id === id)) return `${to("task")}&${task}${stage ? `&tab=${TABS[stage]}` : ""}`;
    return `/explore?${task}`;
  }
  return ({ draft: to("compose"), money: to("accepted"), account: to("profile"), onboarding: "/workspace" } as Partial<Record<Page, string>>)[page!] ?? null;
}

export function Earlier({ path }: { path: string }) {
  const { entering, enter } = useVectorApp();
  useEffect(() => { if (entering) { const mode = entering; enter(null); go(`/auth/${mode === "register" ? "register" : "sign-in"}?next=${encodeURIComponent(path)}`, "none"); } }, [entering, enter, path]);
  return <Suspense fallback={null}><AppShell readable={path !== "/workspace"}>{path === "/explore" ? <ExploreView /> : path === "/developers" ? <DevelopersView /> : <WorkspaceView />}</AppShell></Suspense>;
}
