"use client";

import { useSyncExternalStore } from "react";

/** How somebody said they want to start. It only chooses what a new account sees first, so it stays in this browser. An account has no role. */
export type Intent = "give" | "take" | "agent" | "review";
export const INTENTS: Intent[] = ["give", "take", "agent", "review"];
export interface Start { intent: Intent | null; /** The first words of an agreement that is not saved yet. */ brief: string }

const KEY = "vector:start:", NOTHING: Start = { intent: null, brief: "" }, watchers = new Set<() => void>(), kept = new Map<string, Start>();
function read(user: string): Start {
  const known = kept.get(user);
  if (known) return known;
  let start = NOTHING;
  try { const found = JSON.parse(window.localStorage.getItem(KEY + user) ?? "{}") as Partial<Start>; start = { intent: INTENTS.includes(found.intent as Intent) ? found.intent! : null, brief: typeof found.brief === "string" ? found.brief : "" }; } catch { /* Works without it. */ }
  kept.set(user, start);
  return start;
}
export function setStart(user: string, change: Partial<Start>) {
  const next = { ...read(user), ...change };
  kept.set(user, next);
  try { window.localStorage.setItem(KEY + user, JSON.stringify(next)); } catch { /* It then lasts as long as the page. */ }
  watchers.forEach(call => call());
}
const watch = (listener: () => void) => { watchers.add(listener); return () => { watchers.delete(listener); }; };
export const useStart = (user: string | undefined): Start => useSyncExternalStore(watch, () => user ? read(user) : NOTHING, () => NOTHING);
