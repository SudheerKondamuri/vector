import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { fly, keep } from "./lib/flight";

/** How one page becomes the next: out of the landing page, into the application, with the cords of an agreement, or plainly. */
export type Move = "enter" | "open" | "fade" | "none";

const listeners = new Set<() => void>(), scrolled = new Map<string, number>(), before = new Set<(from: string, to: string) => void>();
const read = () => window.location.pathname + window.location.search;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const agreement = (path: string) => /^\/agreements\/([^/?]+)/.exec(path)?.[1];
let here = read();
window.history.scrollRestoration = "manual";

/** Told right before a page changes, while the old one still stands. */
export const beforeChange = (listener: (from: string, to: string) => void) => { before.add(listener); return () => { before.delete(listener); }; };

function change(move: Move, top: number | null) {
  const from = here, still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  scrolled.set(from, window.scrollY); before.forEach(each => each(from, read()));
  const kept = move === "open" ? keep() : null;
  const update = () => { here = read(); listeners.forEach(each => each()); };
  const arrive = () => { flushSync(update); if (top !== null) window.scrollTo({ top, behavior: "instant" }); if (kept) fly(kept); };
  // The way in has its own movement: the strands of the landing page go on from page to page.
  if (move === "enter" && !still) { document.documentElement.dataset.move = move; arrive(); window.setTimeout(() => { delete document.documentElement.dataset.move; }, 1500); return; }
  if (move === "none" || still || !document.startViewTransition) { arrive(); return; }
  document.documentElement.dataset.move = move;
  const done = () => { delete document.documentElement.dataset.move; };
  document.startViewTransition(arrive).finished.then(done, done);
}

window.addEventListener("popstate", () => { const [a, b] = [agreement(here), agreement(read())]; change(a && a === b ? "none" : a || b ? "open" : "fade", scrolled.get(read()) ?? 0); });

export function go(to: string, move: Move = "fade", replace = false) {
  if (to === read()) return;
  window.history[replace ? "replaceState" : "pushState"](null, "", to);
  change(move, move === "none" ? null : 0);
}

/** After a decision the answer stands at the top of the page, so go there, also with the keyboard's place. */
export const toTop = () => window.requestAnimationFrame(() => {
  document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
  window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
});

export function useRoute() {
  const at = useSyncExternalStore(subscribe, () => here), url = new URL(at, "http://local");
  return { path: url.pathname, parts: url.pathname.split("/").filter(Boolean), query: url.searchParams };
}

export function Link({ to, move, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; move?: Move }) {
  function follow(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented || !to.startsWith("/") || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(to, move);
  }
  return <a href={to} onClick={follow} {...rest} />;
}
