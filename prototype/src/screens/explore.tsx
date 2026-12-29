import { useEffect, useMemo, useRef, useState } from "react";
import { go, Link } from "../router";
import { usePerson, useStore, type Terms } from "../data";
import { how, PERSON, wins } from "../lib/judge";
import { count, date, day, lower, roleOf } from "../lib/say";
import { Evidence } from "../ui/evidence";
import { Button, Money, Pick } from "../ui/kit";
import { Seal } from "../ui/seal";
import { Offline } from "./fresh";

const KINDS = { all: "any work", code: "software", data: "data", text: "writing" } as const, PAYS = { 0: "any amount", 40: "40 or more", 100: "100 or more" } as const, FIRST = { pays: "the best paid", soon: "the most urgent", free: "the least crowded" } as const;
const kind = (terms: Terms): keyof typeof KINDS => terms.deliverables[0]?.format === "change-set" ? "code" : terms.deliverables[0]?.format === "markdown" ? "text" : "data";
const value = (terms: Terms) => Number(terms.rewardAtomic) / 10 ** terms.reward.decimals;

/** The places of an agreement as short lines: a taken one is drawn, a free one is dotted. */
const Places = ({ terms }: { terms: Terms }) => <svg className="places" width="34" height={terms.capacity * 5} aria-hidden="true">{Array.from({ length: terms.capacity }, (_, index) => { const free = index >= terms.capacity - terms.availableSlots, y = index * 5 + 2.5; return <g key={index} data-free={free || undefined}><path d={`M1 ${y}H26`} /><circle cx="30" cy={y} r="1.900" /></g>; })}</svg>;

/** What one has to know before reading everything. */
/** What somebody has to do with an agreement that is open to all: in the list, and beside its button. */
const PART = { sponsor: ["your own agreement", "This is your own agreement."], reviewer: ["you review it", "You are a reviewer of this one."], participant: ["you take part", "You take part in this one."] };

function Brief({ terms, role }: { terms: Terms; role: keyof typeof PART | null }) {
  const offers = terms.policies?.participation.mode === "assigned";
  return (
    <article className="sheet brief" aria-live="polite">
      <header><h2>{terms.title}</h2><Seal print={terms.manifestHash} size={92} /></header>
      {terms.objective.split("\n\n").map(part => <p key={part} className="brief-why">{part}</p>)}
      <ol className="contract-needs">{terms.criteria.map(item => <li key={item.id} data-place={item.id} data-at="12" data-person={item.method === PERSON || undefined}><p>{item.description}</p><small>{how(item)}</small></li>)}</ol>
      <dl><div><dt>You deliver</dt><dd>{terms.deliverables.map(item => item.name === "changes" ? "changes to the attached project" : item.name).join(", ")}</dd></div><div><dt>By</dt><dd>{day(terms.submissionDeadline)}</dd></div><div><dt>Who wins</dt><dd>{wins(terms)}</dd></div></dl>
      <footer><Button look="main" onClick={() => go(`/agreements/${terms.id}${role ? "" : "/terms"}`, "open")}>{role ? "Go to it" : "Read the terms"}</Button><p>{role ? PART[role][1] : offers ? "The sponsor chooses one person from the offers." : `${count(terms.availableSlots, "place is", "places are")} free. Reading costs nothing.`}</p></footer>
    </article>
  );
}

/** Open work. The heading is the filter, the list is on the left, and the chosen agreement lies open on the right. */
export function Explore() {
  const store = useStore(), person = usePerson(), [work, setWork] = useState<keyof typeof KINDS>("all"), [pays, setPays] = useState<keyof typeof PAYS>(0), [first, setFirst] = useState<keyof typeof FIRST>("pays"), [near, setNear] = useState(""), list = useRef<HTMLUListElement>(null);
  const loading = store.view === "loading";
  const open = useMemo(() => loading ? [] : person.open.filter(item => (work === "all" || kind(item) === work) && value(item) >= pays)
    .sort((a, b) => first === "pays" ? value(b) - value(a) : first === "soon" ? a.submissionDeadline.localeCompare(b.submissionDeadline) : b.availableSlots / b.capacity - a.availableSlots / a.capacity), [loading, person, work, pays, first]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || !["j", "k"].includes(event.key) || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return;
      const links = [...list.current?.querySelectorAll<HTMLElement>("h2 a") ?? []], at = links.indexOf(document.activeElement as HTMLElement);
      links[Math.max(0, Math.min(links.length - 1, event.key === "j" ? at + 1 : at - 1))]?.focus();
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, []);
  if (store.view === "offline") return <main id="main"><Offline what="Open work could not be loaded." /></main>;
  if (store.view === "empty" || !person.open.length) return <main id="main"><section className="calm"><h1 tabIndex={-1}>Nothing is open now. <span>Every place is taken or closed.</span></h1><p>Work appears here as soon as its reward is in escrow. Until then you can get your agent ready, or give work yourself.</p><div className="lead-act"><Button look="main" onClick={() => go("/onboarding/agent", "enter")}>Get my agent ready</Button><Button onClick={() => go("/agreements/new", "open")}>Give work</Button></div></section></main>;
  const shown = open.find(item => item.id === near) ?? open[0], role = (id: string) => roleOf(person, store, id);
  return (
    <main id="main" className="explore">
      <h1 className="question" tabIndex={-1}>Show me <Pick label="Kind of work" value={work} options={KINDS} onChange={setWork} /> that pays <Pick label="Smallest reward" value={pays} options={PAYS} onChange={setPays} />, <Pick label="What comes first" value={first} options={FIRST} onChange={setFirst} /> first.</h1>
      <Evidence cord from={1101} active={null} layout={`${shown?.id}${open.length}`} ties={shown ? { [shown.id]: shown.criteria.map(item => item.id) } : {}}
        left={loading ? <div className="loading" role="status"><span className="sr">Loading open work</span>{[62, 70, 56, 66].map(width => <div key={width} className="offer-bone"><i className="bone" style={{ width: 52, height: 52, borderRadius: 26 }} /><div><i className="bone" style={{ width: `${width}%`, height: 19 }} /><i className="bone" style={{ width: `${width + 18}%`, height: 13 }} /></div></div>)}</div>
          : !open.length ? <p className="nothing">Nothing like that is open now. <button type="button" className="inline" onClick={() => { setWork("all"); setPays(0); }}>Show all open work</button></p>
            : <><p className="explore-count" role="status">{count(open.length, "agreement is", "agreements are")} open. The reward of each one is already in escrow.</p><ul ref={list} className="offers">{open.map(item => (
              <li key={item.id} data-near={item === shown || undefined} data-from={item.id} onMouseEnter={() => setNear(item.id)} onFocus={() => setNear(item.id)}>
                <span data-fly={`seal@${item.id}`}><Seal print={item.manifestHash} size={52} wires={4} /></span>
                <div><h2><Link to={`/agreements/${item.id}${role(item.id) ? "" : "/terms"}`} move="open">{item.title}</Link></h2><p className="offer-why">{item.objective.split("\n")[0]}</p><p className="offer-state"><Places terms={item} />{role(item.id) ? PART[role(item.id)!][0] : item.capacity === 1 ? "one place, free" : `${lower(count(item.availableSlots, "of", "of"))} ${lower(count(item.capacity, "place"))} free`}, until {date(item.submissionDeadline)}</p></div>
                <Money reward={item.reward} />
              </li>
            ))}</ul></>}
        right={loading ? <div className="brief-bone" aria-hidden="true"><i className="bone" /></div> : shown ? <Brief key={shown.id} terms={shown} role={role(shown.id)} /> : null} />
    </main>
  );
}
