import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Hold, Sign } from "@/lib/app-data/course";
import { Mark } from "./cords";
import { Seal } from "./seal";

/** What hangs on the line: the work itself, and what is known about it at the end of every hairline. */
export interface Work { id: string; node: ReactNode; holds: Hold[]; /** One sign for the whole cord, when nothing is checked yet. */ sign?: Sign; /** The hold that waits for the viewer. */ turn?: boolean; free?: boolean; /** The viewer's own work. */ yours?: boolean }

interface String { id: string; free?: boolean; yours?: boolean; threads: { d: string; hold: Hold; x: number; y: number }[]; sheath: string; width: number; sign?: { x: number; y: number; sign: Sign }; turn?: boolean }
const SHUT = 3.1, OPEN = 13;

/**
 * One agreement brought close: its line comes out of the seal and goes to the money, and the works hang on it, each on its own cord.
 * At the end of a hairline stands what is known about that requirement: a dot when it holds, a ring when somebody still has to say so.
 */
export function Lead({ print, fly, name, pays, works, children, label, busy }: { print: string | null; fly?: string; name: ReactNode; pays: ReactNode; works: Work[]; children: ReactNode; label: string; busy?: boolean }) {
  const box = useRef<HTMLElement>(null), [drawn, setDrawn] = useState<{ strings: String[]; guide: string; width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const host = box.current;
    if (!host) return;
    const measure = () => {
      // Offsets and not rectangles, because the works may still be swinging when this runs.
      const spot = (each: HTMLElement) => { let x = 0, y = 0; for (let on: HTMLElement | null = each; on && on !== host; on = on.offsetParent as HTMLElement | null) { x += on.offsetLeft; y += on.offsetTop; } return { x, y, w: each.offsetWidth, h: each.offsetHeight }; }, of = (selector: string) => spot(host.querySelector<HTMLElement>(selector)!);
      const seal = of(".lead-seal"), end = of(".lead-pays"), from = seal.x + seal.w + 4, cy = seal.y + seal.h / 2, hung = [...host.querySelectorAll<HTMLElement>("[data-work]")];
      const count = Math.max(1, ...works.map(each => each.holds.length)), step = Math.min(count * SHUT + 6, (seal.h - 6) / Math.max(1, works.length));
      const strings = works.map((work, index): String => {
        const node = spot(hung[index]), top = node.y, x = node.x + Math.min(node.w * .5, 190), y = cy + ((works.length - 1) / 2 - index) * step, wires = Math.max(1, work.holds.length), tied = Boolean(work.sign), open = tied ? SHUT : Math.min(OPEN, node.w * .6 / wires), stop = top - 14;
        // A work right under the seal hangs on the seal itself. Its line would otherwise have to come back.
        const under = x - (wires - 1) / 2 * open < from + 24, bottom = seal.y + seal.h + 3, middle = seal.x + seal.w / 2;
        const line = (offset: number, wide: number) => {
          if (under) { const a = middle - offset * SHUT, b = x - offset * wide, half = bottom + (stop - bottom) * .5; return `M${a} ${bottom}C${a} ${half} ${b} ${half} ${b} ${Math.max(stop - 2, bottom + 4)}L${b} ${stop}`; }
          const ax = x - offset * wide, r = Math.max(10, Math.min(64, stop - y - offset * SHUT - 2)), y0 = cy + offset * SHUT, y1 = y + offset * SHUT, bend = Math.max(from + 40, ax - r), reach = Math.min(90, (bend - from) * .6);
          return `M${from} ${y0}C${from + reach * .5} ${y0} ${from + reach * .5} ${y1} ${from + reach} ${y1}L${bend} ${y1}C${bend + (ax - bend) * .6} ${y1} ${ax} ${y1 + r * .4} ${ax} ${y1 + r}L${ax} ${stop}`;
        };
        return { id: work.id, free: work.free, yours: work.yours, turn: work.turn, sheath: line(0, open), width: (wires - 1) * SHUT + 7, sign: work.sign ? { x, y: stop + 4, sign: work.sign } : undefined,
          threads: (work.holds.length ? work.holds : ["none" as const]).map((hold, at) => { const offset = at - (wires - 1) / 2; return { d: line(offset, open), hold, x: x - offset * open, y: stop + 4 }; }) };
      });
      const last = strings.at(-1)?.threads[0]?.x ?? from, y = Math.round(cy);
      const stop = end.y + end.h < cy ? end.x + end.w : end.x - 16;
      setDrawn({ strings, guide: stop - last > 60 ? `M${Math.max(from + 30, last + 44)} ${y}H${stop}` : "", width: host.offsetWidth, height: host.offsetHeight });
    };
    measure();
    const watch = new ResizeObserver(measure); watch.observe(host); host.querySelectorAll("[data-work]").forEach(each => watch.observe(each));
    return () => watch.disconnect();
  }, [works]);
  return (
    <section ref={box} className="lead" aria-label={label} aria-busy={busy || undefined}>
      {drawn && <svg className="cords strings" width={drawn.width} height={drawn.height} viewBox={`0 0 ${drawn.width} ${drawn.height}`} aria-hidden="true">
        {drawn.guide && <path className="guide" d={drawn.guide} />}
        {drawn.strings.map(item => <g key={item.id} className="lane" data-string={item.id} data-tone={item.free ? "free" : item.yours ? "yours" : undefined}>{!item.free && <path className="sheath" d={item.sheath} strokeWidth={item.width} />}{item.threads.map((thread, index) => <path key={index} className="thread" pathLength={1} data-hold={thread.hold} d={thread.d} />)}</g>)}
        {drawn.strings.map(item => <g key={item.id} className="marks" data-tone={item.yours ? "yours" : undefined}>{item.sign ? <g className="mark" data-turn={item.turn || undefined} style={{ transform: `translate(${item.sign.x}px, ${item.sign.y}px)` }}><Mark sign={item.sign.sign} k={1.35} tall={item.width - 7} /></g>
          : item.threads.map((thread, index) => thread.hold !== "none" && <g key={index} className="mark" data-turn={(item.turn && thread.hold === "waiting") || undefined} style={{ transform: `translate(${thread.x}px, ${thread.y}px)` }}><Mark sign={thread.hold} k={1.25} /></g>)}</g>)}
      </svg>}
      <div className="lead-line"><span className="lead-seal" data-fly={fly}><Seal print={print} size={92} /></span><p className="lead-name">{name}</p><p className="lead-pays">{pays}</p></div>
      <div className="lead-say">{children}</div>
      <h2 className="sr">What it is about</h2>
      <div className="lead-works" data-count={works.length}>{works.map((work, index) => <div key={work.id} data-work={work.id} data-order={index}>{work.node}</div>)}</div>
    </section>
  );
}
