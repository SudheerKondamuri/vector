import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { now } from "../data";
import { draw, STAGES, type Plan } from "../lib/course";
import { amount as sum, Switch } from "./kit";
import { count, inOrder, shortDate, type Row } from "../lib/say";
import { Link } from "../router";
import { Cords, useWidth } from "./cords";
import { Seal } from "./seal";

const DAY = 86_400_000;
type Group = "all" | "turn" | "running" | "done";
type Order = "next" | "pays" | "name";
export interface Look { group: Group; order: Order; by: "stage" | "date"; tight: boolean; find: string }

const inGroup = (row: Row, group: Group) => group === "all" || (group === "turn" ? row.turn : group === "done" ? row.phase === "paid" : row.phase !== "paid" && row.phase !== "draft");
const GROUPS: [Group, string][] = [["all", "All"], ["turn", "Your move"], ["running", "Running"], ["done", "Finished"]];

/** The dates that still lie ahead, from the stage in which the agreement is. */
export function ahead(row: Row) {
  if (!row.dates || row.phase === "paid" || row.phase === "draft") return [];
  const ruling = row.course.lanes.some(lane => lane.signs[4] === "contested");
  return ([["work", 1, "work ends"], ["decision", 3, "decision"], ["objections", 4, "objections end"], ["payout", 5, ruling ? "ruling" : "payout"]] as const).filter(([, stage], at, all) => stage >= row.course.now && !(stage === 4 && ruling) && (at === 0 || row.dates![all[at][0]] !== row.dates![all[at - 1][0]]))
    .map(([key, stage, says]) => ({ stage, says, iso: row.dates![key] })).filter(item => item.iso && Date.parse(item.iso) > now);
}
/** The next date of an agreement: until when somebody has to act or a period stays open. */
export const nextDate = (row: Row) => row.due ?? ahead(row)[0]?.iso ?? null;

/** What happened so far has a fixed width, because only its order matters. From today on it is a real calendar. */
function calendar(rows: Row[], from: number, to: number) {
  const today = from + (to - from) * .27, end = Math.max(now + 8 * DAY, ...rows.flatMap(row => ahead(row).map(item => Date.parse(item.iso)))) + .5 * DAY;
  const x = (value: number) => today + (value - now) / (end - now) * (to - today), marks: { x: number; iso: string }[] = [], wide = (to - today) / ((end - now) / DAY), step = wide >= 58 ? 1 : wide >= 27 ? 2 : wide >= 18 ? 3 : 7;
  const first = new Date(now); first.setHours(12, 0, 0, 0);
  for (let value = first.getTime() + step * DAY; value < end; value += step * DAY) if (x(value) > today + 46 && x(value) < to - 16) marks.push({ x: x(value), iso: new Date(value).toISOString() });
  return { x, marks, today };
}

export function Board({ rows, look, onLook, verb }: { rows: Row[]; look: Look; onLook: (change: Partial<Look>) => void; verb: (row: Row) => { text: string; to: string } | null }) {
  const ruler = useRef<HTMLDivElement>(null), width = useWidth(ruler), find = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => {
    const words = look.find.toLowerCase().split(/\s+/).filter(Boolean), kept = rows.filter(row => inGroup(row, look.group) && words.every(word => row.title.toLowerCase().includes(word)));
    return look.order === "pays" ? [...kept].sort((a, b) => Number(b.reward?.atomic ?? 0) - Number(a.reward?.atomic ?? 0)) : look.order === "name" ? [...kept].sort((a, b) => a.title.localeCompare(b.title)) : inOrder(kept);
  }, [rows, look]);
  const phone = width > 0 && width < 300, high = look.tight ? 38 : phone ? 52 : 60, small = look.tight ? .82 : 1;
  const start = 15, last = width - 12, stages = [0, 1, 2, 3, 4, 5].map(index => start + (last - start) / 5 * index), dates = useMemo(() => calendar(rows, start, last), [rows, last]);

  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return;
      if (event.key === "/") { event.preventDefault(); find.current?.focus(); }
      if (event.key === "j" || event.key === "k") {
        const links = [...list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []], at = links.indexOf(document.activeElement as HTMLElement);
        links[Math.max(0, Math.min(links.length - 1, event.key === "j" ? at + 1 : at - 1))]?.focus();
      }
      if (event.key === "d") onLook({ by: look.by === "date" ? "stage" : "date" });
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, [look.by, onLook]);
  const leave = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === "Escape") { onLook({ find: "" }); event.currentTarget.blur(); } if (event.key === "ArrowDown") { event.preventDefault(); list.current?.querySelector<HTMLElement>("[data-row]")?.focus(); } };

  return (
    <section className="board" aria-labelledby="board-title" data-tight={look.tight || undefined} data-by={look.by} style={{ "--row": `${high}px` } as CSSProperties}>
      <header className="board-tools">
        <h2 id="board-title" className="sr">Your agreements</h2>
        <div className="board-groups" role="group" aria-label="Which agreements">{GROUPS.map(([id, label]) => { const many = rows.filter(row => inGroup(row, id)).length; return <button key={id} type="button" aria-pressed={look.group === id} disabled={!many && look.group !== id} onClick={() => onLook({ group: id })}>{label}<span>{many}</span></button>; })}</div>
        <label className="board-find"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="M10.500 10.500L14 14" /></svg><input ref={find} type="search" value={look.find} placeholder="Find an agreement" aria-label="Find an agreement" onChange={event => onLook({ find: event.target.value })} onKeyDown={leave} /><kbd className="key" aria-hidden="true">/</kbd></label>
        <label className="board-order"><span>Sorted by</span><select value={look.order} onChange={event => onLook({ order: event.target.value as Order })}><option value="next">what comes next</option><option value="pays">what it pays</option><option value="name">name</option></select></label>
        <Switch label="What the lines show" value={look.by} options={[["stage", "Stages"], ["date", "Dates"]] as const} onChange={by => onLook({ by })} />
        <Switch label="How much fits" value={look.tight ? "tight" : "wide"} options={[["wide", <svg key="w" width="16" height="16" viewBox="0 0 16 16"><path d="M2 4H14M2 12H14" /></svg>, "Comfortable rows"], ["tight", <svg key="t" width="16" height="16" viewBox="0 0 16 16"><path d="M2 2.500H14M2 6.200H14M2 9.900H14M2 13.600H14" /></svg>, "Compact rows"]] as const} onChange={value => onLook({ tight: value === "tight" })} />
      </header>
      <div className="board-head" aria-hidden="true">
        <span>Agreement</span>
        <div ref={ruler} className="board-ruler">{width > 0 && <>
          <div data-on={look.by === "stage" || undefined}>{STAGES.map((stage, index) => width < 330 && (index === 2 || index === 4) ? null : <span key={stage} data-edge={index === 5 ? "end" : index === 0 ? "start" : undefined} style={{ left: index === 0 ? 2 : index === 5 ? last + 12 : stages[index] }}>{stage}</span>)}</div>
          <div data-on={look.by === "date" || undefined}><span data-edge="start" style={{ left: 2 }}>So far</span>{dates.marks.map(mark => <span key={mark.iso} style={{ left: mark.x }}>{shortDate(mark.iso)}</span>)}<span className="today" style={{ left: dates.today }}>Today</span></div>
        </>}</div>
        <span className="board-pays">Reward</span>
      </div>
      <p className="sr" role="status">{look.find || look.group !== "all" ? count(shown.length, "agreement") : ""}</p>
      {!shown.length ? <p className="board-none">{look.find ? <>Nothing is called “{look.find}”. <button type="button" className="inline" onClick={() => onLook({ find: "", group: "all" })}>Show all agreements</button></> : look.group === "turn" ? "Nothing waits for you." : "Nothing here yet."}</p> : (
        <ul ref={list} className="board-list">{width > 0 && look.by === "date" && <li className="board-today" aria-hidden="true"><i style={{ left: dates.today }} /></li>}{shown.map((row, index) => {
          const act = verb(row), date = nextDate(row);
          return (
            <li key={row.id} style={{ "--nth": Math.min(index, 12) } as CSSProperties} data-turn={row.turn || undefined} data-phase={row.phase} data-id={row.id}>
              <div className="board-name">{row.invented ? <a href="#invented" data-row onClick={event => event.preventDefault()}><strong>{row.title}</strong></a> : <Link to={`/agreements/${row.id}`} move="open" data-row><strong>{row.title}</strong></Link>}<p>{row.says}</p></div>
              <div className="board-line">{width > 0 && <Line row={row} width={width} high={high} small={small} by={look.by} stages={stages} dates={dates} />}</div>
              <div className="board-pays">{row.reward ? <><span className="money">{sum(row.reward)}</span><small>{row.phase === "paid" ? "paid" : row.turn && date ? `by ${shortDate(date)}` : date ? `until ${shortDate(date)}` : row.funds}</small></> : <small>not set</small>}</div>
              {act && !row.invented && <Link className="board-act" to={act.to} move="open" tabIndex={-1} aria-hidden="true">{act.text}</Link>}
            </li>
          );
        })}</ul>
      )}
    </section>
  );
}

function Line({ row, width, high, small, by, stages, dates }: { row: Row; width: number; high: number; small: number; by: Look["by"]; stages: number[]; dates: ReturnType<typeof calendar> }) {
  const middle = high / 2, dated = by === "date" && row.dates;
  const plan = useMemo((): Plan => {
    const lanes = Math.max(1, row.course.lanes.length), gap = Math.min(15 * small, (high - 14) / Math.max(1, lanes - 1)), tight = Math.min(2.2 * small, (gap - 3) / Math.max(1, row.course.needs.length));
    const base = { middle, gap, tight, open: Math.min(tight * 1.25, tight + .5) };
    if (!dated) return { ...base, x: stages, from: stages[0] + 11 * small, arrive: Math.min(52, (stages[1] - stages[0]) * .5) };
    // The stages so far share the way to today's line: what is finished stands evenly on it, what still runs stands at its end.
    const begin = stages[0], reached = Math.max(1, ...row.course.lanes.filter(lane => lane.signs[1] !== "free").map(lane => Math.max(...Object.keys(lane.signs).map(Number)))), way = dates.today - begin, steps = reached + .6;
    const x = [0, 1, 2, 3, 4, 5].map(stage => stage === 0 ? begin : begin + way * Math.min(1, (stage === reached && stage > 1 ? steps : stage * .9) / steps));
    return { ...base, x, from: begin + 11 * small, arrive: reached === 1 ? dates.today - x[1] : way / steps * .5 };
  }, [row, dated, stages, dates, high, middle, small]);
  const drawing = useMemo(() => draw(row.course, plan), [row, plan]), ends = dated ? ahead(row).map(item => ({ ...item, x: dates.x(Date.parse(item.iso)) })) : [];
  const first = ends.find(item => row.due ? item.iso === row.due : true);
  return (
    <>
      <span className="board-seal" data-fly={row.invented ? undefined : `seal@${row.id}`} style={{ transform: `translate(${plan.x[0] - 13 * small}px, ${middle - 13 * small}px)` }}><Seal print={row.seal} size={Math.round(26 * small)} /></span>
      <Cords fly={row.invented ? undefined : row.id} live drawing={drawing} course={row.course} width={width} height={high} detail="row" k={small} guideTo={dated ? ends.at(-1)?.x ?? 0 : undefined}>
        {ends.map(item => <g key={item.stage} className="deadline" data-next={item === first || undefined} data-turn={(row.turn && item === first) || undefined} style={{ transform: `translate(${item.x}px, ${middle}px)` }}><path d={item === first ? "M0 -8V8" : "M0 -4V4"} />{item === first && high > 50 && <text y={22}>{item.says}</text>}</g>)}
      </Cords>
    </>
  );
}
