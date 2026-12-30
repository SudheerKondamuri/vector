import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { draw, STAGE_KEYS, STAGES, type Course, type StageKey } from "@/lib/app-data/course";
import type { RewardDisplay } from "@/lib/app-data/types";
import { go, Link } from "../route";
import { Cords, useWidth } from "./cords";
import { Money } from "./kit";
import { Seal } from "./seal";

/** Where the lens under the chosen stage begins and how wide the page is. */
const Lens = ({ from, to, width }: { from: number; to: number; width: number }) => {
  const h = 30, side = (x: number, end: number) => `M${x} 0C${x} ${h * .72} ${end + (x - end) * .3} ${h} ${end} ${h}`;
  return <svg className="lens" width={width} height={h} viewBox={`0 0 ${width} ${h}`} aria-hidden="true"><path className="lens-light" d={`${side(from, 0)}L${width} ${h}C${width + (to - width) * .3} ${h} ${to} ${h * .72} ${to} 0Z`} /><path d={side(from, 0)} /><path d={side(to, width)} /></svg>;
};

/**
 * The whole agreement in one picture and at the same time its navigation: the cords show how everybody did, the stages under them open.
 * The chosen stage is under a lens, and the page below is what one sees through it.
 */
export function CourseMap({ id, course, print, stage, notes, reward, funds, onStage, entry, onEntry, thread, box, loose, tying }: {
  id: string; course: Course; print: string | null; stage: StageKey; notes: (string | null)[]; reward: RewardDisplay | null; funds: string; onStage: (stage: StageKey) => void; entry: string | null; onEntry: (id: string) => void; thread: string | null; box: RefObject<HTMLDivElement | null>; /** The text can still change. */ loose?: boolean; /** It is being fixed right now. */ tying?: boolean;
}) {
  const inner = useRef<HTMLDivElement>(null), tabs = useRef<HTMLDivElement>(null), width = useWidth(inner), [near, setNear] = useState<string | null>(null), small = width < 700, at = STAGE_KEYS.indexOf(stage);
  const wires = Math.max(1, course.needs.length), lanes = Math.max(1, course.lanes.length), k = small ? .95 : 1.25, sealed = small ? 58 : 92;
  const plan = useMemo(() => {
    const open = small ? 3 : Math.min(11, 44 / Math.max(1, wires - 1)), tight = small ? 2.4 : 3.2, gap = small ? (wires - 1) * open + 13 : Math.max(38, (wires - 1) * open + 17), start = sealed / 2, end = small ? width - 12 : width - Math.min(232, width * .19);
    const height = Math.max(sealed + 12, (lanes - 1) * gap + (wires - 1) * open + (small ? 26 : 34)), x = [0, 1, 2, 3, 4, 5].map(index => start + (end - start) / 5 * index);
    return { x, middle: height / 2, gap, tight, open, from: sealed + 4, arrive: loose !== undefined && !small ? 26 : Math.min(112, (x[1] - x[0]) * .5), height };
  }, [width, small, wires, lanes, sealed, loose]);
  const drawing = useMemo(() => width ? draw(course, plan) : null, [course, plan, width]), step = plan.x[1] - plan.x[0], half = Math.min(98, step * .47), lit = near ?? entry;
  useEffect(() => {
    // Editing a field also selects its stage. Keep the tab in view without moving the form.
    const row = tabs.current, selected = row?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (small && row && selected) row.scrollLeft = selected.offsetLeft + (selected.offsetWidth - row.clientWidth) / 2;
  }, [stage, small, width]);
  function keys(event: KeyboardEvent) {
    const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? 5 : null;
    if (to === null || !STAGE_KEYS[to]) return;
    event.preventDefault(); onStage(STAGE_KEYS[to]); tabs.current?.querySelector<HTMLElement>(`#tab-${STAGE_KEYS[to]}`)?.focus();
  }
  const free = course.lanes.filter(lane => lane.signs[1] === "free" && !lane.yours), planned = Boolean(loose !== undefined && drawing && course.lanes.length && !small);
  /** Before anybody works on it, the requirements run on alone to where they will be checked. */
  const promise = planned ? course.needs.map((need, index) => {
    const off = index - (course.needs.length - 1) / 2, from = plan.x[1] + plan.arrive + (free.length === 1 ? 76 : 84), [a, b, c] = [plan.x[2], plan.x[3], plan.x[3] + Math.min(step * .4, 60)], end = width - (reward ? 158 : 40), y = (s: number) => plan.middle + off * s;
    const bend = (x1: number, y1: number, x2: number, y2: number) => `C${x1 + (x2 - x1) / 2} ${y1} ${x1 + (x2 - x1) / 2} ${y2} ${x2} ${y2}`;
    return { id: need.id, person: need.stage === 3, x: need.stage === 2 ? a : b, y: y(plan.open), d: `M${from} ${y(plan.tight)}${bend(from, y(plan.tight), a, y(plan.open))}${bend(a, y(plan.open), b, y(plan.open))}${bend(b, y(plan.open), c, y(plan.tight))}${bend(c, y(plan.tight), end, y(plan.tight))}` };
  }) : [];
  return (
    <div ref={box} className="map" data-small={small || undefined} data-loose={loose || undefined} data-tying={tying || undefined} style={{ "--map": `${plan.height}px` } as CSSProperties}>
      <div ref={inner} className="map-in">
        {drawing && <>
          <div className="map-band" aria-hidden="true" style={{ transform: `translateX(${Math.max(-10, plan.x[at] - half)}px)`, width: at === 0 ? half + plan.x[0] + 4 : half * 2 }} />
          <Cords fly={id} live drawing={drawing} course={course} width={width} height={plan.height} detail={small ? "row" : "map"} k={k} lit={lit} thread={thread} guideTo={promise.length ? 0 : small ? undefined : width - (reward ? 158 : 40)}>
            {promise.length > 0 && <g className="promise">{promise.map(item => <path key={item.id} d={item.d} style={{ d: `path("${item.d}")` } as CSSProperties} />)}{promise.map(item => <circle key={item.id} data-person={item.person || undefined} r={3.6} style={{ transform: `translate(${item.x}px, ${item.y}px)` }} />)}</g>}
            {course.lanes.filter(lane => lane.signs[1] !== "free").map(lane => { const drawn = drawing.lanes.find(each => each.id === lane.id)!; return <path key={lane.id} className="grip" d={drawn.sheath} strokeWidth={Math.max(26, plan.gap - 6)} onMouseEnter={() => setNear(lane.id)} onMouseLeave={() => setNear(null)} onClick={() => onEntry(lane.id)} />; })}
          </Cords>
          <span className="map-seal" data-fly={`seal@${id}`} style={{ top: plan.middle - sealed / 2 }}><Seal print={print} size={sealed} wires={loose ? 1 : undefined} /></span>
          {!small && drawing.lanes.map(lane => {
            const source = course.lanes.find(each => each.id === lane.id)!, late = lane.end.x > plan.x[5] - 30, y = late ? lane.end.y - plan.open * (wires - 1) / 2 - 21 : lane.end.y;
            if (lane.tone === "free") return free[Math.floor((free.length - 1) / 2)]?.id === lane.id ? <span key={lane.id} className="lane-name" data-tone="free" style={{ transform: `translate(${lane.end.x + 16}px, ${lane.end.y}px)` }}>{free.length === 1 ? "1 place" : `${free.length} places`}{loose === undefined && " free"}</span> : null;
            return <button key={lane.id} type="button" className="lane-name" data-tone={lane.tone} data-late={late || undefined} data-lit={lit === lane.id || undefined} data-dim={(lit && lit !== lane.id) || undefined} aria-pressed={entry === lane.id} style={{ transform: `translate(${late ? lane.end.x - 120 : lane.end.x + 14}px, ${y}px)` }} onMouseEnter={() => setNear(lane.id)} onMouseLeave={() => setNear(null)} onClick={() => onEntry(lane.id)}>{source.yours ? source.id === "yours" ? source.name : "You" : source.name}</button>;
          })}
          {!small && reward && <p className="map-pays" style={{ top: plan.middle }}><Money reward={reward} /><small>{funds}</small></p>}
        </>}
      </div>
      <div ref={tabs} className="map-tabs" role="tablist" aria-label="Stages of the agreement" onKeyDown={keys}>{STAGES.map((name, index) => (
        <button key={name} type="button" role="tab" id={`tab-${STAGE_KEYS[index]}`} aria-selected={index === at} aria-controls="stage-panel" tabIndex={index === at ? 0 : -1} data-turn={course.turn === index || undefined} data-later={index > course.now || undefined} style={small ? undefined : { left: index === 0 ? 0 : plan.x[index] - half, width: index === 0 ? sealed : half * 2 }} onClick={() => onStage(STAGE_KEYS[index])}><strong>{name}</strong>{notes[index] && <small>{notes[index]}</small>}</button>
      ))}</div>
      {!small && width > 0 && <Lens from={Math.max(-10, plan.x[at] - half)} to={at === 0 ? plan.x[0] * 2 + half - plan.x[0] - 6 : plan.x[at] + half} width={width} />}
    </div>
  );
}

/** The same course as one line at the top edge, while the page is read further down. */
export function Strip({ id, title, course, print, stage, show, act, onStage }: { id: string; title: string; course: Course; print: string | null; stage: StageKey; show: boolean; act: { text: string; to: string } | null; onStage: (stage: StageKey) => void }) {
  return (
    <div className="strip" data-show={show || undefined} inert={!show}>
      <Seal print={print} size={28} /><strong>{title}</strong>
      <div className="strip-stages" role="group" aria-label="Stages">{STAGES.map((name, index) => <button key={name} type="button" aria-current={STAGE_KEYS[index] === stage ? "step" : undefined} data-turn={course.turn === index || undefined} data-later={index > course.now || undefined} onClick={() => onStage(STAGE_KEYS[index])}>{name}</button>)}</div>
      {act ? <Link className="button button-main" to={act.to} move="none" onClick={() => go(act.to, "none")}>{act.text}</Link> : <span className="sr">{id}</span>}
    </div>
  );
}
