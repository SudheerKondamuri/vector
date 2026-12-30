"use client";

import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { flushSync } from "react-dom";
import { fly, keep } from "./motion/flight";

/**
 * The way from page to page inside the application. All its pages stand in one layout that is never taken down, so the cords of an
 * agreement can stay the same cords from one page to the next. Next.js serves every address and keeps the history: it takes over what is
 * written with `pushState`. Everything outside the application is an ordinary visit.
 */
export type Move = /** out of the way in */ "enter" | /** along the cords of an agreement */ "open" | "fade" | "none";

const PAGES = new Set(["workspace", "explore", "agreements", "settlements", "developers", "settings", "activity", "auth", "onboarding"]);
export const isOurs = (path: string) => PAGES.has(path.split("/")[1]);
const listeners = new Set<() => void>(), scrolled = new Map<string, number>();
const read = () => typeof window === "undefined" ? "" : window.location.pathname + window.location.search;
const agreement = (path: string) => /^\/agreements\/([^/?]+)/.exec(path)?.[1];
const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let navigation = 0, motion = 0;
let arriving: string | null = null;
let here = "", prepare: (path: string) => Promise<unknown> | null = () => null;

/** Says how the code of a page is fetched, so that a page is only left when the next one can be shown. */
export function onPrepare(fetching: typeof prepare) { prepare = fetching; }

function change(move: Move, top: number | string | null) {
  const target = read(), turn = ++motion;
  arriving = target;
  scrolled.set(here, window.scrollY);
  const done = () => { if (turn === motion) delete document.documentElement.dataset.move; };
  const kept = move === "open" ? keep() : null;
  const update = () => { here = read(); listeners.forEach(each => each()); };
  const arrive = () => {
    if (turn !== motion) return;
    arriving = null;
    if (target !== read()) return;
    flushSync(update);
    if (typeof top === "string") document.getElementById(top)?.scrollIntoView({ behavior: "instant" }); else if (top !== null) window.scrollTo({ top, behavior: "instant" });
    if (kept) fly(kept);
  };
  // The way in has its own movement: the strands go on from page to page.
  if (move === "enter" && !still()) { document.documentElement.dataset.move = move; queueMicrotask(arrive); window.setTimeout(done, 1500); return; }
  // Later in the same task, because a page may send somebody on while React is still working on it.
  if (move === "none" || still() || !document.startViewTransition) { done(); queueMicrotask(arrive); return; }
  document.documentElement.dataset.move = move;
  const transition = document.startViewTransition(arrive);
  // A later navigation can skip the animation. The update still runs, but ready rejects.
  void transition.ready.catch(() => {});
  void transition.finished.then(done, done);
}

export function go(to: string, move: Move = "fade", replace = false) {
  const url = new URL(to, window.location.origin), target = url.pathname + url.search;
  if (url.origin !== window.location.origin || !isOurs(url.pathname)) { window.location.assign(url.href); return; }
  // The most recent click wins even when a previous chunk is still loading.
  const visit = ++navigation;
  if (target === read() && !url.hash && !window.location.hash) return;
  const start = () => {
    if (visit !== navigation) return;
    window.history[replace ? "replaceState" : "pushState"](null, "", target + url.hash);
    change(move, url.hash ? url.hash.slice(1) : move === "none" ? null : 0);
  };
  const wait = prepare(url.pathname);
  if (wait) void wait.then(start, start); else start();
}
/** Writes another address for what the page already shows. */
export const rename = (to: string) => { window.history.replaceState(null, "", to); here = read(); listeners.forEach(each => each()); };

/** A new agreement gets its number while somebody writes it. It stays the same page then, with everything that is on it. */
const born = new Map<string, string>(); let written = 0;
export const pageKey = (id = "new") => id === "new" ? `new-${written}` : born.get(id) ?? id;
export function settleAs(id: string) {
  if (here.split("?")[0] !== "/agreements/new") return;
  born.set(id, `new-${written}`); written++; rename(`/agreements/${id}`);
}

/** After a decision the answer stands at the top of the page, so go there, also with the keyboard's place. */
export const toTop = () => window.requestAnimationFrame(() => {
  document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: still() ? "instant" : "smooth" });
});

/** On a new page the keyboard's place is at its heading. While the page still loads there is none, so this waits for it, unless somebody has gone on to something else by then. */
export function land() {
  let watch: MutationObserver | undefined;
  const frame = window.requestAnimationFrame(() => {
    const before = document.activeElement;
    const arrived = () => {
      const heading = document.querySelector<HTMLElement>("main [data-first]") ?? document.querySelector<HTMLElement>("main h1"), now = document.activeElement;
      if (heading && (now === before || now === document.body)) heading.focus({ preventScroll: true });
      return Boolean(heading);
    };
    if (arrived()) return;
    watch = new MutationObserver(() => { if (arrived()) watch?.disconnect(); });
    watch.observe(document.body, { childList: true, subtree: true });
  });
  return () => { window.cancelAnimationFrame(frame); watch?.disconnect(); };
}

function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useRoute() {
  const at = useSyncExternalStore(subscribe, () => here, () => "");
  return useMemo(() => { const url = new URL(at || "/", "http://local"); return { /** Empty while the address is not known yet. */ at, path: url.pathname, parts: url.pathname.split("/").filter(Boolean), query: url.searchParams }; }, [at]);
}

/** Keeps to the browser's back and forward. Belongs once into the layout, together with `Follow`, which keeps to the visits that Next.js makes. */
export function useHistory() {
  useLayoutEffect(() => {
    here = read(); listeners.forEach(each => each());
    const before = window.history.scrollRestoration; window.history.scrollRestoration = "manual";
    const back = () => {
      const visit = ++navigation;
      if (!isOurs(window.location.pathname)) return;
      const [a, b] = [agreement(here), agreement(read())], move = () => visit === navigation && change(a && a === b ? "none" : a || b ? "open" : "fade", scrolled.get(read()) ?? 0), wait = prepare(window.location.pathname);
      if (wait) void wait.then(move, move); else move();
    };
    window.addEventListener("popstate", back);
    // Who comes back from another part of the site starts anew.
    return () => { navigation++; motion++; arriving = null; delete document.documentElement.dataset.move; window.removeEventListener("popstate", back); window.history.scrollRestoration = before; here = ""; };
  }, []);
}
export function Follow() {
  const path = usePathname(), query = useSearchParams();
  useEffect(() => { if (isOurs(window.location.pathname) && read() !== here && read() !== arriving) change("fade", 0); }, [path, query]);
  return null;
}

export function Link({ to, move, onClick, ...rest }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { to: string; move?: Move }) {
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || !to.startsWith("/") || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(to, move);
  }
  return <a href={to} onClick={follow} onPointerEnter={() => { if (to.startsWith("/")) void prepare(to.split(/[?#]/)[0]); }} {...rest} />;
}

export function useTitle(title: string) { useEffect(() => { document.title = title ? `${title} | Vector` : "Vector"; }, [title]); }
