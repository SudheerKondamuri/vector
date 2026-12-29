import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

interface Tie { id: string; x: number; y: number; d: string; endX: number; endY: number }

/**
 * Two sides that belong together: what was asked for on the left, the work or the brief on the right. A line joins an item with
 * the places on the paper that it talks about, and only with those. `ties` maps an item (`data-from`) to `data-place` names.
 */
export function Evidence({ left, right, ties, active, layout, className = "", from: least = 1000, cord }: {
  left: ReactNode; right: ReactNode; ties: Record<string, string[]>; active: string | null; /** Changes when either side changes. */ layout: string; className?: string; /** The narrowest window that has both sides next to each other. */ from?: number; /** The lines leave their item as one cord. */ cord?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null), [lines, setLines] = useState<Tie[]>([]), key = JSON.stringify(ties);
  useLayoutEffect(() => {
    const host = box.current;
    if (!host) return;
    const measure = () => {
      const area = host.getBoundingClientRect(), found: Tie[] = [], edge = host.querySelector(".evidence-left")!.getBoundingClientRect().right - area.left;
      if (window.innerWidth >= least) for (const [id, places] of Object.entries(JSON.parse(key) as Record<string, string[]>)) {
        const from = host.querySelector(`[data-from="${id}"]`)?.getBoundingClientRect();
        if (!from) continue;
        for (const [index, place] of places.entries()) {
          const spot = host.querySelector<HTMLElement>(`.evidence-right [data-place="${place}"]`), to = spot?.getBoundingClientRect(), exact = spot?.dataset.at;
          if (!to) continue;
          // Straight to the edge of the column first, so that the line never runs through the text below.
          const x = from.right - area.left + (cord ? 0 : 12), y = from.top - area.top + from.height / 2 + (cord ? (index - (places.length - 1) / 2) * 3 : 0), turn = Math.max(x, edge), endX = to.left - area.left - (exact ? 0 : 12), endY = to.top - area.top + (exact ? Number(exact) : Math.min(to.height / 2, 18)), reach = (endX - turn) * 0.58;
          found.push({ id, x, y, d: `M${x} ${y}L${turn} ${y}C${turn + reach} ${y} ${endX - reach} ${endY} ${endX} ${endY}`, endX, endY });
        }
      }
      setLines(found);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(host);
    window.addEventListener("scroll", measure, { passive: true });
    void window.document.fonts?.ready.then(measure);
    return () => { watch.disconnect(); window.removeEventListener("scroll", measure); };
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

/** Where a measured value lies between the limits that the agreement names. */
export function Range({ value, min, max, unit }: { value: number; min?: number; max?: number; unit: string }) {
  const end = Math.max(value, max ?? 0, (min ?? 0) * 1.4) * (max ? 1.06 : 1.12), at = (number: number) => `${Math.min(100, number / end * 100)}%`;
  const said = min !== undefined && max !== undefined ? `${min} to ${max} ${unit} are allowed` : min !== undefined ? `at least ${min} ${unit} are asked for` : `at most ${max} ${unit} are allowed`;
  return (
    <div className="range"><div className="range-line" aria-hidden="true"><i className="range-allowed" style={{ left: at(min ?? 0), right: max ? `calc(100% - ${at(max)})` : 0 }} /><i className="range-value" style={{ left: at(value) }} /></div><p><strong>{value} {unit}</strong>, {said}</p></div>
  );
}
