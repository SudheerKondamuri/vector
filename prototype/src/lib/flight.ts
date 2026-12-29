/**
 * The cords of an agreement stay the same cords from one page to the next. Before the page changes, their curves and the place of the
 * seal are kept. Afterwards the new drawing starts from them. Without support for this, or with reduced motion, the page just changes.
 */
interface Kept { curves: Map<string, string>; spots: Map<string, { x: number; y: number; width: number }> }

const EASE = "cubic-bezier(.62, 0, .14, 1)", still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The numbers in these paths come in pairs, because `trace` writes nothing but absolute points. */
const moved = (d: string, x: number, y: number, scale = 1) => { let odd = false; return d.replace(/-?\d+(?:\.\d+)?/g, value => { odd = !odd; return String(Math.round((Number(value) * scale + (odd ? x : y)) * 10) / 10); }); };
const shift = (value: string) => { const found = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(value); return found ? { x: Number(found[1]), y: Number(found[2]) } : null; };

export function keep(): Kept {
  const curves = new Map<string, string>(), spots: Kept["spots"] = new Map();
  if (still()) return { curves, spots };
  for (const svg of document.querySelectorAll<SVGSVGElement>("svg[data-cords]")) {
    const at = svg.getBoundingClientRect();
    if (at.bottom < -80 || at.top > window.innerHeight + 80) continue;
    for (const item of svg.querySelectorAll<SVGPathElement>("path[data-strand]")) curves.set(`${svg.dataset.cords}/${item.dataset.strand}`, moved(item.getAttribute("d") ?? "", at.left, at.top));
    for (const item of svg.querySelectorAll<SVGGElement>("g[data-strand]")) { const place = shift(item.style.transform); if (place) spots.set(`${svg.dataset.cords}/${item.dataset.strand}`, { x: at.left + place.x, y: at.top + place.y, width: 0 }); }
  }
  for (const item of document.querySelectorAll<HTMLElement>("[data-fly]")) { const at = item.getBoundingClientRect(); if (at.width && at.bottom > 0 && at.top < window.innerHeight) spots.set(item.dataset.fly!, { x: at.left, y: at.top, width: at.width }); }
  return { curves, spots };
}

export function fly({ curves, spots }: Kept) {
  if (still() || (!curves.size && !spots.size)) return;
  const timing = { duration: 640, easing: EASE, fill: "backwards" as const };
  for (const svg of document.querySelectorAll<SVGSVGElement>("svg[data-cords]")) {
    const at = svg.getBoundingClientRect(), id = svg.dataset.cords;
    if (![...curves.keys()].some(key => key.startsWith(`${id}/`))) continue;
    for (const item of svg.querySelectorAll<SVGPathElement>("path[data-strand]")) {
      const from = curves.get(`${id}/${item.dataset.strand}`), to = item.getAttribute("d") ?? "";
      if (from) item.animate([{ d: `path("${moved(from, -at.left, -at.top)}")` }, { d: `path("${to}")` }] as Keyframe[], timing);
      else item.animate([{ opacity: 0 }, { opacity: 0, offset: .55 }, {}], timing);
    }
    for (const item of svg.querySelectorAll<SVGGElement>("g[data-strand]")) {
      const from = spots.get(`${id}/${item.dataset.strand}`), to = item.style.transform;
      if (from) item.animate([{ transform: `translate(${from.x - at.left}px, ${from.y - at.top}px)` }, { transform: to }], timing);
      else item.animate([{ opacity: 0 }, { opacity: 0, offset: .7 }, {}], timing);
    }
  }
  for (const item of document.querySelectorAll<HTMLElement>("[data-fly]")) {
    const from = spots.get(item.dataset.fly!), at = item.getBoundingClientRect();
    if (from && at.width) item.animate([{ transformOrigin: "0 0", transform: `translate(${from.x - at.left}px, ${from.y - at.top}px) scale(${from.width / at.width})` }, { transformOrigin: "0 0", transform: "none" }], timing);
  }
}
