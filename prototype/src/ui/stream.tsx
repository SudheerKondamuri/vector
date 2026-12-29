import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createSeededRng } from "@/lib/convergence-field";

/** `into`: the line does not run under the element but ends at it, as with a button. */
interface Rail { key: string; y: number; left: number; right: number; into: boolean }
interface Scene { width: number; height: number; rails: Rail[]; top: number; bottom: number; left: number; goal: { x: number; y: number } | null }
interface Line { d: string; far: boolean; light: number; blue: boolean; wide: number; moves: number | null }

const FADES: [string, [number, number][]][] = [["far", [[0, 1], [0.26, 0.6], [0.62, 0.16], [1, 0.02]]], ["near", [[0, 1], [0.5, 0.55], [1, 0]]]];
const TINTS = [["pale", "#b9c6f2"], ["blue", "#4d70ff"]];
const round = (value: number) => Math.round(value * 10) / 10;

/**
 * The stream that leaves the landing page on its right edge arrives here on the left, spreads out, and becomes the lines that
 * the fields and choices of the page stand on. Elements with `data-rail="name"` get a line of their own, `lit` names the one in
 * use, and `data-goal` marks where the lit line goes on to.
 */
export function Stream({ lit, cut, layout, seed = 20 }: { lit?: string | null; /** The service cannot be reached: the lines end before they arrive. */ cut?: boolean; /** Changes when the fields change. */ layout: string; seed?: number }) {
  const box = useRef<HTMLDivElement>(null), [scene, setScene] = useState<Scene | null>(null);
  useLayoutEffect(() => {
    const element = box.current, host = element?.parentElement;
    if (!element || !host) return;
    const measure = () => {
      const area = element.getBoundingClientRect(), block = host.querySelector("[data-stream-block]")?.getBoundingClientRect(), goal = host.querySelector("[data-goal]")?.getBoundingClientRect();
      if (!block) return;
      const rails = [...host.querySelectorAll<HTMLElement>("[data-rail]")].map(item => {
        const into = item.dataset.railInto !== undefined, at = item.getBoundingClientRect();
        return { key: item.dataset.rail!, y: round((into ? at.top + at.height / 2 : at.bottom - 0.5) - area.top), left: at.left - area.left, right: at.right - area.left, into };
      });
      setScene({ width: area.width, height: area.height, rails, top: block.top - area.top, bottom: block.bottom - area.top, left: block.left - area.left, goal: goal && goal.width ? { x: goal.left - area.left, y: goal.top - area.top + goal.height / 2 } : null });
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(host); for (const item of host.querySelectorAll("[data-stream-block],[data-rail],[data-goal]")) watch.observe(item);
    void window.document.fonts?.ready.then(measure);
    return () => watch.disconnect();
  }, [layout]);

  const drawn = useMemo(() => {
    if (!scene) return null;
    const { width: W, height: H, top, bottom, left } = scene, random = createSeededRng(seed), narrow = W < 760;
    const enter = narrow ? Math.max(92, top * 0.4) : H * 0.375, N = narrow ? 64 : 128, out: Line[] = [];
    for (let index = 0; index < N; index++) {
      const t = index / (N - 1), lean = (t - 0.5) * 2, core = 1 - Math.abs(lean);
      const y0 = enter + lean * H * 0.047 + (random() - 0.5) * 10;
      // Lines crowd together near the middle and thin out towards the edges, as on the landing page.
      const spread = Math.sign(lean) * Math.abs(lean) ** 1.35;
      const y1 = narrow ? enter + spread * enter * 0.92 + (random() - 0.5) * 8 : H * 0.46 + spread * H * 0.66 + (random() - 0.5) * H * 0.045;
      const behind = !narrow && y1 > top - 34 && y1 < bottom + 34, end = behind ? left - 40 - random() * left * 0.24 : W + 20;
      const b = narrow ? W * 0.55 : Math.min(left, W * 0.6) * (0.52 + random() * 0.2), a = Math.min(b * 0.62, W * (narrow ? 0.2 : 0.07 + random() * 0.08)), sway = (random() - 0.5) * H * 0.06;
      const stop = cut ? Math.min(end, left * (0.38 + random() * 0.3)) : end, turn = Math.min(b, stop);
      const blue = random() > 0.58, strong = random() > 0.8;
      out.push({
        d: `M0 ${round(y0)}C${round(a)} ${round(y0 + sway * 0.35)} ${round(turn * 0.55)} ${round(y1 - sway)} ${round(turn)} ${round(y1)}L${round(stop)} ${round(y1 + (behind || cut ? 0 : sway * 0.4))}`,
        far: !behind, light: (0.2 + core * 0.62) * (strong ? 1.25 : 0.72), blue, wide: strong ? 1.5 + core * 0.7 : 0.8 + random() * 0.4, moves: random() > 0.7 ? round(random() * -18) : null,
      });
    }
    return { out, enter, narrow };
  }, [scene, cut, seed]);

  const roots = useMemo(() => {
    if (!scene || !drawn) return [];
    const { width: W, rails, goal, left } = scene, { enter, narrow } = drawn;
    return rails.map((rail, index) => {
      const y0 = enter + (index - (rails.length - 1) / 2) * 6, way = narrow ? rail.into ? "" : `M0 ${rail.y}` : `M0 ${round(y0)}C${round(left * 0.2)} ${round(y0)} ${round(left * 0.44)} ${rail.y} ${round(left * 0.76)} ${rail.y}`;
      if (cut) return { ...rail, way: narrow ? "" : `M0 ${round(y0)}C${round(left * 0.2)} ${round(y0)} ${round(left * 0.36)} ${rail.y} ${round(left * 0.6)} ${rail.y}`, on: "" };
      const on = rail.into ? "" : lit === rail.key && goal ? `M${round(rail.right)} ${rail.y}C${round(rail.right + (goal.x - rail.right) * 0.6)} ${rail.y} ${round(goal.x - (goal.x - rail.right) * 0.6)} ${round(goal.y)} ${round(goal.x)} ${round(goal.y)}` : goal ? "" : `M${round(rail.right)} ${rail.y}L${W} ${rail.y}`;
      return { ...rail, way: way && `${way}L${round(rail.left - (rail.into ? 12 : 0))} ${rail.y}`, on };
    });
  }, [scene, drawn, lit, cut]);

  return (
    <div ref={box} className="stream" aria-hidden="true">
      {scene && drawn && [false, true].map(moving => (
        // The lines that move are a picture of their own, so that the browser does not draw the others again and again.
        <svg key={String(moving)} width={scene.width} height={scene.height} viewBox={`0 0 ${scene.width} ${scene.height}`}>
          {!moving && <defs>{FADES.flatMap(([fade, stops]) => TINTS.map(([tint, color]) => (
            <linearGradient key={fade + tint} id={`stream-${fade}-${tint}`} gradientUnits="userSpaceOnUse" x1="0" y1="0" y2="0" x2={fade === "far" ? scene.width : Math.max(1, scene.left - 34)}>{stops.map(([at, light]) => <stop key={at} offset={at} stopColor={color} stopOpacity={light} />)}</linearGradient>
          )))}<linearGradient id="stream-out" gradientUnits="userSpaceOnUse" x1={roots[0]?.right ?? 0} y1="0" y2="0" x2={scene.width}><stop offset="0" stopColor="#6c7ab5" /><stop offset="1" stopColor="#6c7ab5" stopOpacity="0" /></linearGradient></defs>}
          {drawn.out.filter(line => (line.moves !== null) === moving).map((line, index) => (
            <path key={index} d={line.d} className="stream-line" data-moves={moving || undefined} pathLength={moving ? 100 : undefined} stroke={`url(#stream-${line.far ? "far" : "near"}-${line.blue ? "blue" : "pale"})`} style={{ strokeOpacity: Math.min(1, line.light), strokeWidth: line.wide, animationDelay: moving ? `${line.moves}s` : undefined }} />
          ))}
          {!moving && roots.map(root => (
            <g key={root.key} className="stream-root" data-lit={lit === root.key || undefined}>
              {root.way && <path d={root.way} className="stream-way" />}
              {!cut && !root.into && <path d={`M${round(root.left)} ${root.y}L${round(root.right)} ${root.y}`} className="stream-rail" />}
              {root.on && <path d={root.on} className="stream-on" stroke={scene.goal ? undefined : "url(#stream-out)"} />}
              {lit === root.key && !cut && root.way && <path d={`${root.way}${root.into ? "" : `L${round(root.right)} ${root.y}`}`} className="stream-pulse" pathLength="100" />}
            </g>
          ))}
        </svg>
      ))}
    </div>
  );
}
