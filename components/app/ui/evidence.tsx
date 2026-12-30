import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

interface Tie { id: string; x: number; y: number; d: string; endX: number; endY: number }

/**
 * Two sides that belong together: what was asked for on the left, the work or the brief on the right. A line joins an item with the
 * places on the paper that it talks about, and only with those. `ties` maps an item (`data-from`) to the names of places (`data-place`).
 */
export function Evidence({ left, right, ties, active, layout, className = "", from: least = 1000, cord }: {
  left: ReactNode; right: ReactNode; ties: Record<string, string[]>; active: string | null; /** Changes when either side changes. */ layout: string; className?: string; /** The narrowest window that has both sides next to each other. */ from?: number; /** The lines leave their item as one cord. */ cord?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null), [lines, setLines] = useState<Tie[]>([]), key = JSON.stringify(ties);
  useLayoutEffect(() => {
    const host = box.current;
    if (!host) return;
    let frame = 0, last = "";
    const measure = () => {
      frame = 0;
      const area = host.getBoundingClientRect(), found: Tie[] = [], edge = host.querySelector(".evidence-left")!.getBoundingClientRect().right - area.left;
      if (window.innerWidth >= least) for (const [id, places] of Object.entries(JSON.parse(key) as Record<string, string[]>)) {
        const from = places.length ? host.querySelector(`[data-from="${CSS.escape(id)}"]`)?.getBoundingClientRect() : null;
        if (!from) continue;
        for (const [index, place] of places.entries()) {
          const spot = place ? host.querySelector<HTMLElement>(`.evidence-right [data-place="${CSS.escape(place)}"]`) : null, to = spot?.getBoundingClientRect(), exact = spot?.dataset.at;
          if (!to) continue;
          // Straight to the edge of the column first, so that the line never runs through the text below.
          const x = from.right - area.left + (cord ? 0 : 12), y = from.top - area.top + from.height / 2 + (cord ? (index - (places.length - 1) / 2) * 3 : 0), turn = Math.max(x, edge), endX = to.left - area.left - (exact ? 0 : 12), endY = to.top - area.top + (exact ? Number(exact) : Math.min(to.height / 2, 18)), reach = (endX - turn) * 0.58;
          found.push({ id, x, y, d: `M${x} ${y}L${turn} ${y}C${turn + reach} ${y} ${endX - reach} ${endY} ${endX} ${endY}`, endX, endY });
        }
      }
      const next = JSON.stringify(found);
      if (next !== last) { last = next; setLines(found); }
    };
    const soon = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    measure();
    const watch = new ResizeObserver(soon), content = new MutationObserver(soon);
    watch.observe(host); content.observe(host.querySelector(".evidence-right")!, { childList: true, subtree: true });
    // The paper scrolls inside its own frame too, so every scroll inside counts.
    window.addEventListener("scroll", soon, { passive: true, capture: true });
    void document.fonts?.ready.then(soon);
    return () => { watch.disconnect(); content.disconnect(); window.removeEventListener("scroll", soon, { capture: true }); window.cancelAnimationFrame(frame); };
  }, [key, layout, least, cord]);
  return (
    <div ref={box} className={`evidence ${className}`}>
      <div className="evidence-left">{left}</div>
      <div className="evidence-right">{right}</div>
      {lines.length > 0 && <svg className="ties" aria-hidden="true">{lines.map((line, index) => (
        <g key={index} data-active={active === line.id || undefined}><path d={line.d} style={{ d: `path("${line.d}")` } as CSSProperties} />{!cord && <><circle style={{ transform: `translate(${line.x}px, ${line.y}px)` }} r="3" /><circle style={{ transform: `translate(${line.endX}px, ${line.endY}px)` }} r="3" /></>}</g>
      ))}</svg>}
    </div>
  );
}

const say = (value: number) => value.toLocaleString("en-GB", { maximumFractionDigits: 6 });
/** Where a measured value lies between the limits that the agreement names. */
export function Range({ value, min, max, unit }: { value: number; min?: number; max?: number; unit: string }) {
  const low = Math.min(0, value, min ?? 0, max ?? 0), end = Math.max(value, max ?? 0, (min ?? 0) * 1.4) * (max === undefined ? 1.12 : 1.06) || 1, at = (number: number) => `${Math.max(0, Math.min(100, (number - low) / (end - low) * 100))}%`, of = unit ? ` ${unit}` : "";
  const said = min !== undefined && max !== undefined ? `${say(min)} to ${say(max)}${of} are allowed` : min !== undefined ? `at least ${say(min)}${of} are asked for` : `at most ${say(max!)}${of} are allowed`;
  return <div className="range"><div className="range-line" aria-hidden="true"><i className="range-allowed" style={{ left: at(min ?? low), right: max === undefined ? 0 : `calc(100% - ${at(max)})` }} /><i className="range-value" style={{ left: at(value) }} /></div><p><strong>{say(value)}{of}</strong>, {said}</p></div>;
}
