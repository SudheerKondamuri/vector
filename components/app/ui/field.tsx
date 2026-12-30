import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createField, type Field as Strands, type Scene } from "../motion/field";
import { arrival, landing, type Box } from "../motion/scenes";

let field: Strands | null = null, river = false, waiting = 0;
/** Where the landing page shows its river, while it is still there. */
function seen(): Box | null {
  const art = typeof document === "undefined" ? null : document.querySelector(".vec-canvas-wrap")?.getBoundingClientRect();
  return art && art.bottom > 80 && art.top < window.innerHeight ? { x: art.left, y: art.top, width: art.width, height: art.height } : null;
}

/** The canvas behind the way in. Someone who comes from the landing page finds its river here, at the same place, and it goes on from there. */
export function Field() {
  const canvas = useRef<HTMLCanvasElement>(null), [from] = useState(seen);
  useLayoutEffect(() => {
    try { field = createField(canvas.current!); } catch { field = null; }
    river = false; if (field && from) { field.show(landing(from), 0); river = true; }
    return () => { window.clearTimeout(waiting); waiting = 0; field?.stop(); field = null; };
  }, [from]);
  return <canvas ref={canvas} className="field" aria-hidden="true" style={{ display: "none" }} />;
}

/** Gives the strands another place whenever `key` changes. Whoever opens the page itself finds them in place. */
export function useScene(build: () => Scene | null, key: string, { ms = 620, speed = .055 }: { ms?: number; speed?: number } = {}) {
  const old = useRef<string | null>(null), made = useRef(build);
  useLayoutEffect(() => { made.current = build; });
  useLayoutEffect(() => {
    if (!field) return;
    const scene = made.current(); if (!scene) return;
    window.clearTimeout(waiting); waiting = 0;
    if (!field.lit) field.show(scene, 0, "fade");
    else if (old.current === null) field.show(scene, river ? 1500 : 1100, "far"); else field.show(scene, ms);
    river = false; old.current = key;
  }, [key, ms]);
  useEffect(() => { field?.speed(speed); }, [speed]);
}

/** Where an element stands, or will stand when its entrance is over. */
function place(element: HTMLElement): Box {
  let x = -window.scrollX, y = -window.scrollY, at: HTMLElement | null = element;
  while (at) { x += at.offsetLeft; y += at.offsetTop; at = at.offsetParent as HTMLElement | null; if (at) { x += at.clientLeft; y += at.clientTop; } }
  return { x: Math.round(x), y: Math.round(y), width: element.offsetWidth, height: element.offsetHeight };
}

/** The place of elements on the page, measured again whenever it can have changed. */
export function useBoxes(host: RefObject<HTMLElement | null>, names: string[], key: string): Record<string, Box | null> | null {
  const [boxes, setBoxes] = useState<Record<string, Box | null> | null>(null), list = names.join();
  useLayoutEffect(() => {
    const root = host.current; if (!root) return;
    const measure = () => { const next = Object.fromEntries(list.split(",").map(name => { const element = root.querySelector<HTMLElement>(`[data-box="${name}"]`); return [name, element?.offsetWidth ? place(element) : null]; })); setBoxes(old => JSON.stringify(old) === JSON.stringify(next) ? old : next); };
    measure(); const watch = new ResizeObserver(measure); watch.observe(root); for (const each of root.querySelectorAll("[data-box]")) watch.observe(each);
    window.addEventListener("scroll", measure, { passive: true }); void document.fonts?.ready.then(measure);
    return () => { watch.disconnect(); window.removeEventListener("scroll", measure); };
  }, [host, list, key]);
  return boxes;
}

const rest = () => { delete document.documentElement.dataset.arriving; field?.hide(); };
/** Somebody comes in. The strands wait for the page behind the way in, because it still has to ask the server. */
export function comeIn() {
  if (!field?.lit) return;
  if (!field.live) { field.hide(); return; }
  document.documentElement.dataset.arriving = "waiting";
  window.clearTimeout(waiting); waiting = window.setTimeout(() => { waiting = 0; rest(); }, 2600);
}
/** The page is there. The strands become the line of its first agreement, and then its own drawing takes over. Without one they just go. */
export function settle() {
  if (!waiting) return;
  window.clearTimeout(waiting); waiting = 0;
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
    const scene = field?.lit ? arrival(field.now) : null;
    if (!scene) { rest(); return; }
    document.documentElement.dataset.arriving = "true"; field!.show(scene, 1000, "kin"); window.setTimeout(rest, 960);
  }));
}
/** For a page: from when on it is drawn, so that whoever comes in arrives on it. */
export function useSettled(drawn: boolean) { useEffect(() => { if (drawn) settle(); }, [drawn]); }
/** Whether the strands are on their way into a page. */
export const isArriving = () => waiting > 0;
