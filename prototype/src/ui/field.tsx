import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createField, type Field as Strands, type Scene } from "../lib/field";
import { arrival, landing, type Box } from "../lib/scenes";
import { beforeChange } from "../router";

let field: Strands | null = null, seen: Box | null = null;
/** Remembers where the landing page showed its river, so that it goes on from there. */
beforeChange(from => { const art = from === "/" ? document.querySelector(".vec-canvas-wrap")?.getBoundingClientRect() : null; seen = art && art.bottom > 80 ? { x: art.left, y: art.top, width: art.width, height: art.height } : null; });

/** The canvas behind the way in. It stands before every page that uses it. */
export function Field() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    // The landing page leaves its light ground behind, which the application does not use.
    document.documentElement.classList.add("in-app"); try { field = createField(canvas.current!); } catch { field = null; }
    return () => { document.documentElement.classList.remove("in-app"); field?.stop(); field = null; };
  }, []);
  return <canvas ref={canvas} className="field" aria-hidden="true" style={{ display: "none" }} />;
}

/** Gives the strands another place whenever `key` changes. From the landing page they come as its river. Whoever opens the page itself finds them in place. */
export function useScene(build: () => Scene | null, key: string, { ms = 620, speed = .055 }: { ms?: number; speed?: number } = {}) {
  const old = useRef<string | null>(null), made = useRef(build); made.current = build;
  useLayoutEffect(() => {
    if (!field) return;
    const scene = made.current(); if (!scene) return;
    if (!field.lit && seen) { field.show(landing(seen), 0); field.show(scene, 1500, "far"); seen = null; }
    else if (!field.lit) field.show(scene, 0, "fade");
    else if (old.current === null) field.show(scene, 1100, "far"); else field.show(scene, ms);
    old.current = key;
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

/** On the way in, the strands become the line of the first agreement. The page shows its own drawing when they have arrived. */
export function gather() {
  const root = document.documentElement;
  if (!field?.lit) return;
  if (!field.live) { field.hide(); return; }
  root.dataset.arriving = "true";
  const arrived = () => { delete root.dataset.arriving; field?.hide(); };
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => { const scene = field?.lit ? arrival(field.now) : null; if (!scene) { arrived(); return; } field!.show(scene, 1000, "kin"); window.setTimeout(arrived, 960); }));
}
