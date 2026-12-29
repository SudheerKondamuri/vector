import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { draw, STAGES, STAGE_KEYS, type Course, type Drawing, type Sign, type StageKey } from "../lib/course";

export function useWidth(box: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setWidth(Math.round(element.getBoundingClientRect().width));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, [box]);
  return width;
}

/** Each sign has a shape of its own: a dot, a full disc, a ring, a cross, a diamond, a bar, a tick. */
function Mark({ sign, x, y, k, turn, tone }: { sign: Sign; x: number; y: number; k: number; turn: boolean; tone: string }) {
  const at = `translate(${x} ${y}) scale(${k})`;
  const shape = sign === "free" ? <circle r="3" className="m-ring" />
    : sign === "arrived" ? <circle r="2.7" className="m-dot" />
      : sign === "passed" ? <circle r="4" className="m-passed" />
        : sign === "waiting" ? <circle r={turn ? 4.6 : 4} className="m-wait" />
          : sign === "failed" ? <path d="M-3.6 -3.6L3.6 3.6M3.6 -3.6L-3.6 3.6" className="m-cross" />
            : sign === "contested" ? <path d="M0 -5.4L5.4 0L0 5.4L-5.4 0Z" className="m-diamond" />
              : sign === "aside" ? <path d="M0 -4.5V4.5" className="m-bar" />
                : sign === "paid" ? <><circle r="7" className="m-paid" /><path d="M-3 .2L-.9 2.4L3.200 -2.200" className="m-tick" /></>
                  : <path d="M3.500 -4V0H-4M-1.200 -2.800L-4 0L-1.200 2.800" className="m-cross" />;
  return <g transform={at} className="mark" data-sign={sign} data-tone={tone} data-turn={turn || undefined}>{turn && <circle r="10" className="m-halo" />}{shape}</g>;
}

function Sheet({ x, y, k, terms }: { x: number; y: number; k: number; terms: Course["terms"] }) {
  return <g transform={`translate(${x} ${y}) scale(${k})`} className="mark-terms" data-terms={terms}><path d="M-5 -6.500H2.200L5 -3.700V6.500H-5Z" /></g>;
}

export function Picture({ drawing, width, height, k, course, lit }: { drawing: Drawing; width: number; height: number; k: number; course: Course; lit?: string | null }) {
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      {drawing.lines.map(line => <path key={line.id} d={line.d} className="line" data-tone={line.tone} data-fixed={course.terms !== "open" || undefined} data-dim={lit && !line.id.startsWith(lit) && line.tone !== "guide" ? true : undefined} />)}
      <Sheet x={drawing.x[0]} y={drawing.middle} k={k} terms={course.terms} />
      {drawing.marks.map(mark => <g key={`${mark.id}-${mark.stage}`} data-dim={lit && lit !== mark.id ? true : undefined} className="mark-group"><Mark {...mark} k={k} /></g>)}
    </svg>
  );
}

/** The small course in a row. The sentence beside it says the same in words, so it is hidden from screen readers. */
export function CourseLine({ course, order = 0, grow }: { course: Course; order?: number; grow?: string }) {
  const box = useRef<HTMLDivElement>(null), width = useWidth(box);
  const small = width > 0 && width < 430;
  const height = 52, drawing = useMemo(() => width ? draw(course, { width, height, gap: 14, tail: small ? 9 : 44 }) : null, [course, width, small]);
  return <div ref={box} className="course" data-grow={grow} style={{ height, animationDelay: `${120 + order * 55}ms` }}>{drawing && <Picture drawing={drawing} width={width} height={height} k={1} course={course} />}</div>;
}

export function CourseHead() {
  const box = useRef<HTMLDivElement>(null), width = useWidth(box);
  return <div ref={box} className="course-head" aria-hidden="true">{width > 0 && STAGES.map((stage, index) => <span key={stage} style={{ left: 2 + index * (width - 51) / 5 }}>{stage}</span>)}</div>;
}

/** The course at full size. It is the navigation of the agreement: every stage opens, and so does every line. */
export function CourseMap({ course, stage, notes, onStage, entry, onEntry, grow }: {
  course: Course; stage: StageKey; notes: string[]; onStage: (stage: StageKey) => void; entry: string | null; onEntry: (id: string) => void; grow?: string;
}) {
  const box = useRef<HTMLDivElement>(null), tabs = useRef<HTMLDivElement>(null), width = useWidth(box);
  const small = width > 0 && width < 760, gap = small ? 24 : 38, height = Math.max(small ? 88 : 116, course.lanes.length * gap + (small ? 28 : 46));
  const drawing = useMemo(() => width ? draw(course, { width, height, gap, named: !small, start: small ? 9 : 12, tail: small ? 14 : Math.max(120, width / 6 - 14) }) : null, [course, width, height, gap, small]);
  const selected = STAGE_KEYS.indexOf(stage);
  useEffect(() => { if (small) tabs.current?.children[selected]?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" }); }, [selected, small]);
  function step(event: React.KeyboardEvent) {
    const next = event.key === "ArrowRight" ? selected + 1 : event.key === "ArrowLeft" ? selected - 1 : event.key === "Home" ? 0 : event.key === "End" ? 5 : null;
    if (next === null || !STAGE_KEYS[next]) return;
    event.preventDefault(); onStage(STAGE_KEYS[next]); (tabs.current?.children[next] as HTMLElement | undefined)?.focus();
  }
  const column = drawing && !small ? { left: drawing.x[selected] - 22, width: (selected === 5 ? width - drawing.x[5] : drawing.x[1] - drawing.x[0]) + 8 } : null;
  return (
    <div className="map" data-small={small || undefined} style={column ? { "--at": `${Math.round(column.left + column.width / 2)}px` } as CSSProperties : undefined}>
      {column && <div className="map-light" style={column} aria-hidden="true" />}
      <div ref={tabs} className="map-tabs" role="tablist" aria-label="Stages of the agreement" onKeyDown={step}>
        {STAGES.map((label, index) => (
          <button key={label} type="button" role="tab" id={`tab-${STAGE_KEYS[index]}`} aria-selected={index === selected} aria-controls="stage-panel" tabIndex={index === selected ? 0 : -1} className="map-tab"
            data-ahead={index > course.now || undefined} style={drawing && !small ? { left: drawing.x[index] - 8, width: index === 5 ? width - drawing.x[5] + 8 : drawing.x[1] - drawing.x[0] - 8 } : undefined} onClick={() => onStage(STAGE_KEYS[index])}>
            <span>{label}{course.turn === index && <i className="map-turn" title="Your move"><span className="sr">, your move</span></i>}</span>{" "}<small>{notes[index]}</small>
          </button>
        ))}
      </div>
      <div ref={box} className="map-lines course" data-grow={grow} style={{ height }}>
        {drawing && <Picture drawing={drawing} width={width} height={height} k={small ? 1.15 : 1.7} course={course} lit={entry} />}
        {drawing && !small && drawing.lanes.map(lane => lane.id.startsWith("free") || lane.id.startsWith("other")
          ? <span key={lane.id} className="lane-name" style={{ left: drawing.x[1] + 2, top: lane.y }}>{lane.name}</span>
          : <button key={lane.id} type="button" className="lane-name" aria-pressed={entry === lane.id} style={{ left: drawing.x[1] + 2, top: lane.y }} onClick={() => onEntry(lane.id)}>{lane.name}</button>)}
      </div>
    </div>
  );
}
