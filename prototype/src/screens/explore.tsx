import { useState } from "react";
import { go, Link } from "../router";
import { usePerson, useStore, type Terms } from "../data";
import { count, day } from "../lib/say";
import { Evidence } from "../ui/evidence";
import { Button, Money, Say } from "../ui/kit";
import { Paper } from "../ui/paper";
import { Dotted, Offline } from "./fresh";

/** The places of a task as short lines: taken ones are drawn, free ones are dotted. */
export function Places({ terms }: { terms: Terms }) {
  return <svg className="places" width="46" height={terms.capacity * 7 + 2} aria-hidden="true">{Array.from({ length: terms.capacity }, (_, index) => { const free = index >= terms.capacity - terms.availableSlots, y = index * 7 + 4.5; return <g key={index} data-free={free || undefined}><path d={`M1 ${y}H36`} /><circle cx="41" cy={y} r="2.300" /></g>; })}</svg>;
}

const KINDS = [["all", "any work"], ["code", "software"], ["data", "data"], ["text", "writing"]] as const;
const kind = (terms: Terms) => terms.deliverables[0]?.format === "change-set" ? "code" : terms.deliverables[0]?.format === "markdown" ? "text" : "data";

/** Open work as a list, and the brief of the nearest one to read right away. The paper is the same one that opens. */
export function Explore() {
  const store = useStore(), person = usePerson(), [work, setWork] = useState<string>("all"), [pays, setPays] = useState(0), [near, setNear] = useState("");
  if (store.view === "offline") return <main id="main"><Offline what="The open tasks could not be loaded." /></main>;
  if (store.view === "empty" || !person.open.length) return <main id="main"><section className="state"><Say first="Nothing is open now." then="Every place is taken or closed." /><p>A task appears here as soon as its reward is in escrow. Until then you can get your agent ready, or give work yourself.</p><div className="choices"><Button look="main" onClick={() => go("/onboarding/agent", "enter")}>Get my agent ready</Button><Button onClick={() => go("/onboarding/give", "enter")}>Give work</Button></div><Dotted ends={[7, 5, 8, 6]} /></section></main>;
  const loading = store.view === "loading", open = loading ? [] : person.open.filter(item => (work === "all" || kind(item) === work) && Number(item.rewardAtomic) / 10 ** item.reward.decimals >= pays);
  const shown = open.find(item => item.id === near) ?? open[0];
  return (
    <main id="main" className="explore">
      <Evidence className="reading" from={1181} active={shown?.id ?? null} layout={shown?.id ?? ""} ties={shown ? { [shown.id]: ["paper"] } : {}}
        left={<>
          <Say first="Open work." then="Read the brief, then take a place." />
          <p className="ask">Show me <select aria-label="Kind of work" value={work} onChange={event => setWork(event.target.value)}>{KINDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select> that pays <select aria-label="Smallest reward" value={pays} onChange={event => setPays(Number(event.target.value))}><option value={0}>any amount</option><option value={40}>40 or more</option><option value={100}>100 or more</option></select>.</p>
          {loading ? <div className="loading" role="status"><span className="sr">Loading the open tasks</span>{[72, 58, 66, 50].map(width => <div key={width} className="offer-bone"><i className="bone" style={{ width: `${width}%`, height: 22 }} /><i className="bone" style={{ width: `${width - 24}%`, height: 12 }} /></div>)}</div>
            : !open.length ? <p className="tasks-none">Nothing like that is open now.{(work !== "all" || pays > 0) && <> <button type="button" className="inline" onClick={() => { setWork("all"); setPays(0); }}>Show all open work</button></>}</p>
              : <ul className="offers">{open.map(item => (
                <li key={item.id} data-from={item.id} data-near={item === shown || undefined} onMouseEnter={() => setNear(item.id)} onFocus={() => setNear(item.id)}>
                  <div><h2><Link to={`/agreements/${item.id}/terms`} move="open">{item.title}</Link></h2><p className="offer-why">{item.objective.split("\n")[0]}</p><p className="offer-state"><Places terms={item} />{count(item.availableSlots, "place", "places")} free, closes {day(item.submissionDeadline)}</p></div>
                  <Money reward={item.reward} />
                </li>
              ))}</ul>}
        </>}
        right={loading ? <div className="peek" aria-hidden="true"><i className="bone peek-bone" /></div> : shown && <Link to={`/agreements/${shown.id}/terms`} move="open" className="peek" tabIndex={-1} aria-hidden="true"><Paper key={shown.id} terms={shown} peek /></Link>} />
    </main>
  );
}
