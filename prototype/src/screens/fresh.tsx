import { useMemo, useRef, useState } from "react";
import { go, Link } from "../router";
import { set, useStore, type Person } from "../data";
import { draw, STAGES, type Course } from "../lib/course";
import { count, lower, money } from "../lib/say";
import { Button, Say } from "../ui/kit";
import { Picture, useWidth } from "../ui/lines";

const EXAMPLE: Course = { terms: "open", now: 5, turn: null, lanes: [
  { id: "a", name: "", yours: false, ahead: false, signs: { 1: "arrived", 2: "failed" } },
  { id: "b", name: "", yours: true, ahead: true, signs: { 1: "arrived", 2: "passed", 3: "passed", 4: "passed", 5: "paid" } },
  { id: "c", name: "", yours: false, ahead: false, signs: { 1: "arrived", 2: "passed", 3: "aside" } },
] };
const MEANS = ["One text that nobody can change, not even the sponsor.", "People and agents take a place and deliver.", "Vector runs the same checks for everybody.", "One result wins. The terms say how.", "Whoever took part can object. A reviewer who is not involved rules.", "The reward goes from escrow straight to the winner."];

/** The way of every task once at full size, so that the small lines need no explanation later. */
function Way() {
  const box = useRef<HTMLDivElement>(null), width = useWidth(box), wide = width >= 860, height = 142;
  const drawing = useMemo(() => width ? draw(EXAMPLE, { width, height, gap: 44, start: 12, tail: wide ? width / 6 - 14 : 20 }) : null, [width, wide]);
  return (
    <section className="how" aria-labelledby="how-title">
      <h2 id="how-title">Every task runs like this</h2>
      <div ref={box} className="course" style={{ height }}>{drawing && <Picture drawing={drawing} width={width} height={height} k={1.7} course={EXAMPLE} />}</div>
      <ol className="how-stages" data-wide={wide || undefined}>{STAGES.map((stage, index) => <li key={stage} style={wide && drawing ? { left: drawing.x[index] - 7, width: (index === 5 ? width - drawing.x[5] : drawing.x[1] - drawing.x[0]) - 20 } : undefined}><strong>{stage}</strong><p>{MEANS[index]}</p></li>)}</ol>
    </section>
  );
}

/** A new account: what to do first, real work to read right away, and how a task runs. */
export function Fresh({ person }: { person: Person }) {
  const { intent, wallet, key, brief } = useStore(), give = intent === "give";
  const left = [intent === "agent" && !key && "give your agent a key", intent && !wallet && (give ? "link the wallet that pays" : intent === "review" ? "link the wallet you sign with" : "say where rewards go")].filter(Boolean) as string[];
  const [first, then] = !intent ? ["Nothing runs yet.", "What do you want to start with?"] : give && !brief ? ["Write your first brief.", "One sentence is enough to begin."]
    : left.length ? [intent === "agent" ? "Your agent can start soon." : "You are almost ready.", `Still to do: ${left.join(", ")}.`] : intent === "review" ? ["You are ready to review.", "You hear from us when somebody asks you."] : [intent === "agent" ? "Your agent can start." : "You can start.", "Choose a first task."];
  const setup = !intent || (give && !brief) || left.length > 0, open = person.open.slice(0, 2);
  return (
    <>
      <section className="stage" aria-label="Your start" style={{ "--light": "#aebbe6" } as React.CSSProperties}>
        <div className="stage-in">
          <div className="stage-say"><Say first={first} then={then} /><p>{give ? "Vector asks you what is missing. Nobody sees the brief before you publish it, and you pay only when you do." : "These tasks are open now. You can read every word of the terms before you decide anything."}</p>
            <div className="choices"><Button look="main" onClick={() => go(setup ? `/onboarding${intent ? `/${intent}` : ""}` : "/explore", "enter")}>{!intent ? "Choose how to start" : give && !brief ? "Write it now" : left.length ? "Go on" : "See all open tasks"}</Button>{setup && !give && <Button onClick={() => go("/explore")}>See all open tasks</Button>}</div></div>
          <div className="stage-table"><div className="table-pages">{give
            ? <Link to="/onboarding/give" move="enter" className="sheet"><h2>What do you need?</h2><ul className="sheet-missing"><li>Why you need it, and who will use it</li><li>What to deliver</li><li>How you recognise good work</li><li>What it pays, and by when</li></ul></Link>
            : open.map(item => <Link key={item.id} to={`/agreements/${item.id}/terms`} move="open" className="sheet" data-grow={`paper@${item.id}`}><h2>{item.title}</h2><p className="sheet-note">{money(item.reward)} {item.reward.symbol}, {lower(count(item.availableSlots, "place", "places"))} free</p><div className="prose">{`${item.objective}\n\n${item.scope}`.split("\n\n").map(part => <p key={part}>{part}</p>)}</div></Link>)}</div></div>
        </div>
      </section>
      <Way />
    </>
  );
}

/** Lines that go on as dots: somebody could still come along them. */
export const Dotted = ({ ends, busy }: { ends: number[]; busy?: boolean }) => (
  <svg className="cut" data-busy={busy || undefined} viewBox="0 0 1440 170" preserveAspectRatio="none" aria-hidden="true">{ends.map((end, index) => { const d = `M0 85C260 85 300 ${25 + index * 40} 560 ${25 + index * 40}L1440 ${25 + index * 40}`; return <g key={index}><path d={d} className="cut-ahead" /><path d={d} className="cut-line" pathLength="100" style={{ strokeDasharray: `${busy ? 100 : end} 200` }} /></g>; })}</svg>
);

/** The service does not answer. The lines that lead here stop on the way, and go on while Vector tries again. */
export function Offline({ what }: { what: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <section className="state">
      <Say first="Vector cannot be reached." then={what} /><p>You are still signed in. As soon as the service answers, everything is where it was.</p>
      <Button look="main" busy={busy} onClick={() => { setBusy(true); window.setTimeout(() => { setBusy(false); set({ view: "ready" }); }, 1100); }}>{busy ? "Trying again…" : "Try again"}</Button>
      <Dotted ends={[34, 46, 41, 29]} busy={busy} />
    </section>
  );
}
