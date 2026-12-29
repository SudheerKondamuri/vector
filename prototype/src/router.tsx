import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { flushSync } from "react-dom";

/** How one screen becomes the next: along the stream, into the app, from a row to its agreement, or plainly. */
export type Move = "pan" | "enter" | "open" | "fade" | "none";

const listeners = new Set<() => void>(), scrolled = new Map<string, number>();
const read = () => window.location.pathname + window.location.search;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const agreement = (path: string) => /^\/agreements\/([^/?]+)/.exec(path)?.[1];
let here = read();
window.history.scrollRestoration = "manual";

/** Things that both screens show carry the same `data-grow`, so that they move to their new place instead of fading away and back. */
function name(id: string) {
  for (const item of document.querySelectorAll<HTMLElement>(`[data-grow$="@${CSS.escape(id)}"]`)) {
    const at = item.getBoundingClientRect(), seen = at.width > 0 && at.bottom > 0 && at.top < window.innerHeight;
    item.style.viewTransitionName = seen ? `grow-${item.dataset.grow!.replace(/[^a-z0-9]/gi, "-")}` : "";
    item.style.setProperty("view-transition-class", item.dataset.grow!.split("@")[0] === "paper" ? "paper" : "none");
  }
}

function change(move: Move, top: number | null) {
  const from = here, still = window.matchMedia("(prefers-reduced-motion: reduce)").matches, id = move === "open" ? agreement(read()) ?? agreement(from) : undefined;
  const update = () => { here = read(); listeners.forEach(each => each()); };
  scrolled.set(from, window.scrollY);
  if (move === "none" || still || !document.startViewTransition) { update(); if (top !== null) window.scrollTo({ top, behavior: "instant" }); return; }
  document.documentElement.dataset.move = move;
  if (id) name(id);
  void document.startViewTransition(() => { flushSync(update); if (top !== null) window.scrollTo({ top, behavior: "instant" }); if (id) name(id); }).finished.finally(() => {
    delete document.documentElement.dataset.move;
    for (const item of document.querySelectorAll<HTMLElement>("[data-grow]")) item.style.viewTransitionName = "";
  });
}

window.addEventListener("popstate", () => { const [a, b] = [agreement(here), agreement(read())]; change(a && b ? "none" : a || b ? "open" : "fade", scrolled.get(read()) ?? 0); });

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
