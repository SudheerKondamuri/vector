"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { isServiceUnavailableError, VectorApiError } from "./client";

/**
 * What the server said last, kept while the application stays open. A page that was seen before is there at once, and then up to date
 * again. Several parts of a page that need the same thing ask for it once.
 */
interface Kept { data: unknown; error: unknown; /** When the last answer came. */ at: number; /** The latest request, because an answer that was overtaken does not count. */ turn: number; running: Promise<void> | null }
const NOTHING: Kept = { data: undefined, error: null, at: 0, turn: 0, running: null };
const kept = new Map<string, Kept>(), watchers = new Map<string, Set<() => void>>();

/** Never starts again, not even after `forget`: a slow answer for one account may not be taken for the answer that the next one waits for. */
let turns = 0;
let refused: (() => void) | null = null;
/** Says what happens when the server does not know the session any more, for example after somebody signed out in another window. */
export function onRefused(call: () => void) { refused = call; return () => { if (refused === call) refused = null; }; }

function put(key: string, change: Partial<Kept>) {
  kept.set(key, { ...(kept.get(key) ?? NOTHING), ...change });
  watchers.get(key)?.forEach(call => call());
}

/** Asks the server. `now`: also if somebody is asking already, because what they get may be from before a change. */
export function read<T>(key: string, load: () => Promise<T>, now = false): Promise<void> {
  const from = kept.get(key) ?? NOTHING;
  if (from.running && !now) return from.running;
  const turn = ++turns, own = () => kept.get(key)?.turn === turn;
  const running = load().then(
    data => { if (own()) put(key, { data, error: null, at: Date.now(), running: null }); },
    error => { if (own()) put(key, { error, at: Date.now(), running: null }); if (error instanceof VectorApiError && error.status === 401) refused?.(); });
  // An error with no earlier data must not linger while a retry or post-commit refresh is on the way.
  put(key, { turn, running, ...(from.data === undefined ? { error: null } : {}) });
  return running;
}
/** What is known without asking. */
export const known = <T>(key: string) => kept.get(key)?.data as T | undefined;
/** The last failure when nothing is known yet, or during a stale read. */
export const problem = (key: string) => kept.get(key)?.error ?? null;
/** Something is known already, for example from a list. The page that needs all of it still asks. */
export function learn<T>(key: string, data: T) { if (kept.get(key)?.data === undefined) put(key, { data }); }
const forgetting = new Set<() => void>();
/** For whatever else is kept of an account outside the pages. */
export const onForget = (call: () => void) => { forgetting.add(call); };
/** Everything of one account goes when somebody signs out. */
export function forget() { forgetting.forEach(call => call()); for (const key of [...kept.keys()]) { kept.delete(key); watchers.get(key)?.forEach(call => call()); } }
/** Things that a change touches are read again by the pages that show them. */
export function stale(...prefixes: string[]) { for (const key of kept.keys()) if (prefixes.some(prefix => key.startsWith(prefix))) put(key, { at: 0, ...(kept.get(key)?.data === undefined ? { error: null } : {}) }); }

export interface Live<T> { data: T | undefined; error: unknown; /** Nothing is known yet. */ loading: boolean; /** What is shown may be old, because the service does not answer. */ away: boolean; at: number; again: () => Promise<void> }

/** `every`: how often to ask while the page is looked at, in milliseconds. `fresh`: how old an answer may be without asking again. */
export function useLive<T>(key: string | null, load: () => Promise<T>, { every = 0, fresh = 4_000 }: { every?: number; fresh?: number } = {}): Live<T> {
  const latest = useRef(load);
  useEffect(() => { latest.current = load; });
  const subscribe = useCallback((listener: () => void) => {
    if (!key) return () => {};
    const set = watchers.get(key) ?? new Set(); set.add(listener); watchers.set(key, set);
    return () => { set.delete(listener); if (!set.size) watchers.delete(key); };
  }, [key]);
  const now = useSyncExternalStore(subscribe, () => (key && kept.get(key)) || NOTHING, () => NOTHING);
  const again = useCallback(() => key ? read(key, () => latest.current(), true) : Promise.resolve(), [key]);
  const away = Boolean(now.error) && isServiceUnavailableError(now.error), old = Boolean(key) && !now.at && !now.running;
  useEffect(() => {
    if (!key) return;
    const refresh = (age: number) => { if (document.visibilityState === "visible" && Date.now() - (kept.get(key)?.at ?? 0) >= age) void read(key, () => latest.current()); };
    const back = () => refresh(fresh);
    back();
    document.addEventListener("visibilitychange", back);
    const timer = every ? window.setInterval(() => refresh(every * .9), every) : 0;
    return () => { document.removeEventListener("visibilitychange", back); window.clearInterval(timer); };
  }, [key, every, fresh]);
  // Marked as old by a change somewhere else.
  useEffect(() => { if (key && old) void read(key, () => latest.current()); }, [key, old]);
  // The page comes back by itself when the service does.
  useEffect(() => { if (!key || !away) return; const timer = window.setTimeout(() => void read(key, () => latest.current()), 9_000); return () => window.clearTimeout(timer); }, [key, away, now.at]);
  return { data: now.data as T | undefined, error: now.error, loading: now.data === undefined && !now.error, away, at: now.at, again };
}

const ticking = new Set<() => void>();
let clock = 0, shown = 0;
function tick(listener: () => void) {
  ticking.add(listener);
  // The first who looks after a while gets the time of now. Nothing else may move it, because everybody on the page has to see the same.
  if (!clock) { shown = Date.now(); clock = window.setInterval(() => { shown = Date.now(); ticking.forEach(call => call()); }, 15_000); }
  return () => { ticking.delete(listener); if (!ticking.size) { window.clearInterval(clock); clock = 0; } };
}
/** The time, for everything on a page that says "today" or how long something still takes. It moves every quarter of a minute. */
export function useNow(): number { return useSyncExternalStore(tick, () => shown || (shown = Date.now()), () => 0); }
