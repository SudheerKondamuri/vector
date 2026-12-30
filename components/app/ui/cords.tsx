import { useLayoutEffect, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import type { Course, DrawnLane, Drawing, Hold, Sign } from "@/lib/app-data/course";

export function useWidth(box: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const host = box.current;
    if (!host) return;
    const measure = () => setWidth(Math.round(host.getBoundingClientRect().width));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(host);
    return () => watch.disconnect();
  }, [box]);
  return width;
}

const at = (x: number, y: number): CSSProperties => ({ transform: `translate(${x}px, ${y}px)` });
const path = (d: string): CSSProperties => ({ d: `path("${d}")` } as CSSProperties);

/** Every sign has its own shape, so that it can be read without its colour. `k` is its scale. */
export function Mark({ sign, k = 1, tall = 0 }: { sign: Sign | Hold; k?: number; /** How high the cord is that a delivery ties together. */ tall?: number }) {
  if (sign === "arrived") return <rect className="n-knot" x={-1.9 * k} y={-tall / 2 - 2.6 * k} width={3.8 * k} height={tall + 5.2 * k} rx={1.9 * k} />;
  if (sign === "passed") return <circle className="n-passed" r={3.1 * k} />;
  if (sign === "waiting") return <circle className="n-waiting" r={3.5 * k} />;
  if (sign === "free") return <circle className="n-free" r={3.3 * k} />;
  if (sign === "failed") return <path className="n-failed" d={`M${-2.9 * k} ${-2.9 * k}L${2.9 * k} ${2.9 * k}M${2.9 * k} ${-2.9 * k}L${-2.9 * k} ${2.9 * k}`} />;
  if (sign === "contested") return <path className="n-contested" d={`M0 ${-4.700 * k}L${4.700 * k} 0L0 ${4.700 * k}L${-4.700 * k} 0Z`} />;
  if (sign === "aside") return <path className="n-aside" d={`M0 ${-tall / 2 - 3 * k}V${tall / 2 + 3 * k}`} />;
  if (sign === "paid" || sign === "returned") return <g className="n-paid"><circle r={5.4 * k} /><path d={`M${-2.400 * k} ${.1 * k}L${-.7 * k} ${1.8 * k}L${2.500 * k} ${-1.800 * k}`} /></g>;
  return null;
}

/** Cords as they were computed. `detail` says whether each hairline shows its own result or the cord shows one for all. */
export function Cords({ drawing, course, width, height, detail, lit, thread, k = 1, children, guideTo, fly, live }: {
  drawing: Drawing; course: Course; width: number; height: number; detail: "row" | "map"; lit?: string | null; /** A requirement that is looked at on every cord. */ thread?: string | null; k?: number; children?: ReactNode; guideTo?: number; /** The agreement whose cords these are, so that they stay the same on the next page. */ fly?: string; /** Changes of the drawing move. */ live?: boolean;
}) {
  const wires = Math.max(1, course.needs.length), solid = drawing.lanes.filter(lane => lane.tone !== "free"), ahead = drawing.lanes.find(lane => lane.id === drawing.ahead);
  const furthest = solid.length ? Math.max(...solid.map(lane => lane.end.x)) : drawing.x[0], paid = solid.some(lane => lane.signs.some(item => item.stage === 5)), end = guideTo ?? drawing.x[5];
  const guide = paid || !drawing.lanes.length ? null : { x: Math.max(ahead ? ahead.end.x : furthest, drawing.x[1]) + 14 * k, y: drawing.middle };
  return (
    <svg className="cords" data-detail={detail} data-cords={fly} data-live={live || undefined} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {guide && guide.x < end - 8 && <path className="guide" d={`M${guide.x} ${guide.y}H${end}`} />}
      {[...drawing.lanes].sort((a, b) => Number(a.id === drawing.ahead) - Number(b.id === drawing.ahead)).map(lane => (
        <g key={lane.id} className="lane" data-tone={lane.tone} data-dim={lit && lit !== lane.id ? true : undefined} data-lit={lit === lane.id || undefined}>
          {lane.tone !== "free" && <path className="sheath" data-strand={`${lane.id}/sheath`} d={lane.sheath} strokeWidth={lane.width} style={path(lane.sheath)} />}
          {lane.threads.map(item => <path key={item.id} className="thread" data-strand={`${lane.id}/${item.id}`} data-hold={item.hold} data-lit={thread === item.id || undefined} data-dim={thread && thread !== item.id ? true : undefined} d={item.d} style={path(item.d)} />)}
          {lane.threads.map(item => item.broken && <path key={item.id} className="broken" data-strand={`${lane.id}/${item.id}/broken`} data-dim={thread && thread !== item.id ? true : undefined} d={item.broken} style={path(item.broken)} />)}
          {lane.again && <path className="again" data-strand={`${lane.id}/again`} d={lane.again} style={path(lane.again)} />}
        </g>
      ))}
      {drawing.lanes.map(lane => <Marks key={lane.id} lane={lane} course={course} detail={detail} k={k} wires={wires} dim={Boolean(lit && lit !== lane.id)} thread={thread} />)}
      {children}
    </svg>
  );
}

function Marks({ lane, course, detail, k, wires, dim, thread }: { lane: DrawnLane; course: Course; detail: "row" | "map"; k: number; wires: number; dim: boolean; thread?: string | null }) {
  const reached = Math.max(...lane.signs.map(item => item.stage)), high = lane.width - 7, split = (stage: number) => detail === "map" && course.needs.some(item => item.stage === stage);
  return (
    <g className="marks" data-tone={lane.tone} data-dim={dim || undefined}>
      {lane.signs.filter(item => !split(item.stage)).map(item => (
        <g key={item.stage} className="mark" data-strand={`${lane.id}/at-${item.stage}`} data-turn={item.turn || undefined} data-sign={item.sign} style={at(item.x, item.y)}>
          {item.stage === 4 && item.sign === "waiting" && detail === "map" ? <rect className="n-waiting" x={-3.4 * k} y={-high / 2 - 5 * k} width={6.8 * k} height={high + 10 * k} rx={3.4 * k} /> : <Mark sign={item.sign} k={k} tall={high} />}
        </g>
      ))}
      {detail === "map" && wires > 0 && lane.threads.filter(item => item.hold !== "none" && split(item.id === "all" ? 0 : course.needs.find(need => need.id === item.id)!.stage) && course.needs.find(need => need.id === item.id)!.stage <= reached).map(item => (
        <g key={item.id} className="mark" data-strand={`${lane.id}/on-${item.id}`} data-hold={item.hold} data-dim={thread && thread !== item.id ? true : undefined} data-turn={course.turn === course.needs.find(need => need.id === item.id)!.stage || undefined} style={at(item.x, item.y)}><Mark sign={item.hold} k={k} /></g>
      ))}
    </g>
  );
}
