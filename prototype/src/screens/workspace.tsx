import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import type { InboxItem } from "@/lib/app-data/types";
import { byParticipant, participantName } from "@/lib/app-data/participants";
import { now, set, usePerson, useStore, type Person, type State, type Terms } from "../data";
import type { Hold } from "../lib/course";
import { count, date, day, heldUntil, holds, lower, noun, rowsOf, type Row } from "../lib/say";
import { go, Link } from "../router";
import { Board, nextDate, type Look } from "../ui/board";
import { Button, Money } from "../ui/kit";
import { Lead, type Work } from "../ui/lead";
import { Change, Delivered, Design } from "../ui/sheet";
import { Fresh, Offline } from "./fresh";

interface Waiting { id: string; title: string; due: string | null; people: number; first: string; then: string; text: string; verb: string; to: string; works: Work[] }

/** Everything that waits for this person, one entry for each agreement, with the work itself. */
function waitingFor(person: Person, { who, brief, places, sent }: State): Waiting[] {
  const tasks = new Map<string, InboxItem>();
  for (const item of person.inbox) if (!tasks.has(item.taskId)) tasks.set(item.taskId, item);
  const list = [...tasks.values()].map((item): Waiting => {
    const id = item.taskId, terms = person.terms[id], review = person.reviews[id], [one, many] = noun(terms), to = (stage: string) => `/agreements/${id}/${stage}`, base = { id, title: item.title, due: item.due, people: 0 };
    const by = item.due ? day(item.due) : "", blank = (terms?.criteria ?? []).map((): Hold => "none");
    const holds = (entry: string) => terms.criteria.map((each): Hold => { const status = review.candidates.find(one => one.id === entry)!.outcomes.find(one => one.criterion === each.id)?.status; return status === "passed" ? "passed" : status === "failed" ? "failed" : "waiting"; });
    if (item.action === "judge" || item.action === "choose-winner") {
      const entries = byParticipant(review), pictures = terms.deliverables.some(each => each.name === "design.png");
      return { ...base, people: entries.length, first: `${count(entries.length, `${one} is`, `${many} are`)} in.`, then: `Choose the ${entries.length === 2 ? "better" : "best"} one.`, text: `If you do not decide by ${date(item.due!)}, an independent reviewer does.`, verb: `Compare the ${many}`, to: to("decision"),
        works: entries.map(entry => ({ id: entry.id, turn: true, holds: holds(entry.id), node: pictures
          ? <Link to={`${to("decision")}?entry=${entry.id}`} move="open" className="print" data-fly={`work@${entry.id}`}><Design id={entry.id} alt={`Design by ${participantName(review, entry.id)}`} /></Link>
          : <Link to={`${to("decision")}?entry=${entry.id}`} move="open" className="sheet page" aria-label={`The ${one} by ${participantName(review, entry.id)}`}><Delivered id={entry.id} name={terms.deliverables[0].name} /></Link> })) };
    }
    if (item.action === "choose-participant") {
      const offers = person.proposals[id];
      return { ...base, people: offers.length, first: `${count(offers.length, "person wants", "people want")} this work.`, then: "Choose who does it.", text: `Nobody can start before you choose. The offers end on ${date(item.due!)}.`, verb: "Read the offers", to: to("work"),
        works: offers.map(offer => ({ id: offer.id, turn: true, sign: "waiting", holds: blank, node: <Link to={`${to("work")}?entry=${offer.id}`} move="open" className="sheet page"><h3>{offer.participant}</h3><p className="sheet-note">{offer.record.won ? `Won ${offer.record.won} of ${offer.record.submitted} tasks here` : `Delivered ${offer.record.submitted} times here, won none yet`}</p><div className="prose">{offer.message.split("\n\n").map(part => <p key={part}>{part}</p>)}</div></Link> })) };
    }
    if (item.action === "resubmit") {
      const own = review.candidates.find(each => each.id === review.ownSubmission)!, failed = own.outcomes.filter(each => each.status === "failed").length, path = person.submissions[own.id]?.changes?.[0]?.path ?? "";
      return { ...base, people: 1, first: `Your ${one} fails ${lower(count(failed, "check"))}.`, then: "You can send one more.", text: `The new version replaces this one if you send it by ${by}.`, verb: "See what failed", to: to("checks"),
        works: [{ id: own.id, yours: true, holds: holds(own.id), node: <Link to={to("checks")} move="open" className="sheet page page-code"><h3>{path}</h3><Change id={own.id} path={path} still /></Link> }] };
    }
    if (item.action === "rule") {
      const dispute = review.disputes.find(each => !each.outcome)!, said = review.audit?.decisions.find(each => each.subject === `${dispute.submissionId}/${dispute.criterion}`);
      return { ...base, people: 2, first: "A rejection is disputed.", then: "Read both sides.", text: `If nobody rules before ${by}, the rejection stands.`, verb: "Open the case", to: to("objections"),
        works: [{ id: "sponsor", holds: ["contested"], turn: true, node: <Link to={to("objections")} move="open" className="sheet page page-says"><p>{said?.reason}</p><footer>The sponsor rejects the report</footer></Link> }, { id: "objection", holds: ["contested"], turn: true, node: <Link to={to("objections")} move="open" className="sheet page page-says"><p>{dispute.reason}</p><footer>{participantName(review, dispute.submissionId)} objects</footer></Link> }] };
    }
    if (item.action === "accept-appointment") return { ...base, people: 1, first: "You are asked to review.", then: "Read the terms, then answer.", text: "The agreement cannot open before you say yes or no.", verb: "Read the terms", to: to("terms"),
      works: [{ id: "terms", turn: true, sign: "waiting", holds: blank, node: <Link to={to("terms")} move="open" className="sheet page page-wide"><h3>{terms.title}</h3><div className="prose"><p>{terms.objective}</p></div><Needs terms={terms} /></Link> }] };
    const draft = (terms as unknown as { draft?: { title: string; objective?: string } }).draft;
    return { ...base, first: "One draft is unfinished.", then: "Say how you will recognise good work.", text: "Nobody sees it before you publish it.", verb: "Go on writing", to: to("terms"), works: [started(to("terms"), draft?.title ?? "", draft?.objective)] };
  });
  for (const id of places) if (!(id in sent) && person.terms[id] && !person.participation.reservations.some(item => item.taskId === id)) {
    const terms = person.terms[id], to = `/agreements/${id}/work`;
    list.push({ id, title: terms.title, due: heldUntil(terms), people: 1, first: "Your place is held.", then: `Deliver within ${holds(terms)}.`, text: "If nothing comes in that time, the place is free for somebody else again.", verb: "Start the work", to,
      works: [{ id: "yours", yours: true, turn: true, sign: "free", holds: terms.criteria.map((): Hold => "none"), node: <Link to={to} move="open" className="sheet page page-wide"><h3>What you deliver</h3><ul className="sheet-missing">{terms.deliverables.map(item => <li key={item.name}>{item.name === "changes" ? "The project with your changes" : item.name}</li>)}</ul><Needs terms={terms} /></Link> }] });
  }
  if (brief && who === "new") list.push({ id: "local", title: brief, due: null, people: 0, first: "Your first brief is started.", then: "Say how you will recognise good work.", text: "Nobody sees it before you publish it.", verb: "Go on writing", to: "/agreements/local/terms", works: [started("/agreements/local/terms", brief)] });
  const soon = (item: Waiting) => item.due && Date.parse(item.due) - now < 86_400_000 ? 0 : 1;
  // First what is due within a day, then where most people wait for an answer.
  return list.sort((a, b) => soon(a) - soon(b) || b.people - a.people || (a.due ?? "9").localeCompare(b.due ?? "9"));
}
const Needs = ({ terms }: { terms: Terms }) => <div className="page-needs"><h4>What good work is</h4><ul>{terms.criteria.map(item => <li key={item.id}>{item.description}</li>)}</ul></div>;
const started = (to: string, title: string, objective?: string): Work => ({ id: "draft", free: true, sign: "free", holds: ["none"], node: <Link to={to} move="open" className="sheet page page-wide"><h3>{title}</h3>{objective && <div className="prose"><p>{objective}</p></div>}<ul className="sheet-missing"><li>What to deliver</li><li>How it is checked</li><li>What it pays, and by when</li></ul></Link> });

function Now({ items, person }: { items: Waiting[]; person: Person }) {
  const [at, setAt] = useState(0), index = Math.min(at, items.length - 1), item = items[index], terms = person.terms[item.id], reward = terms && !("draft" in terms) ? terms.reward : null;
  const step = (by: number) => setAt((index + by + items.length) % items.length);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.altKey || event.ctrlKey || event.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return; if (event.key === "ArrowRight") step(1); if (event.key === "ArrowLeft") step(-1); };
    if (items.length < 2) return; window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  });
  return (
    <Lead key={item.id} label="What waits for you" print={reward ? terms.manifestHash : null} fly={`seal@${item.id}`} works={item.works} name={<Link to={`/agreements/${item.id}`} move="open">{item.title}</Link>} pays={reward ? <Money reward={reward} /> : <span className="lead-none">No reward yet</span>}>
      <h1 tabIndex={-1}>{item.first} <span>{item.then}</span></h1>
      <p>{item.text}</p>
      <div className="lead-act"><Button look="main" onClick={() => go(item.to, "open")}>{item.verb}</Button>
        {items.length > 1 && <div className="lead-turn" role="group" aria-label="What else waits for you"><button type="button" aria-label="Previous" onClick={() => step(-1)}><svg width="16" height="16" viewBox="0 0 16 16"><path d="M10 3L5 8L10 13" /></svg></button><span aria-live="polite">{index + 1} of {items.length}</span><button type="button" aria-label="Next" onClick={() => step(1)}><svg width="16" height="16" viewBox="0 0 16 16"><path d="M6 3L11 8L6 13" /></svg></button></div>}</div>
    </Lead>
  );
}

/** Nothing waits: what happens next by itself. */
function Calm({ rows }: { rows: Row[] }) {
  const running = rows.filter(row => row.phase !== "paid" && row.phase !== "draft" && !row.invented), soon = running.flatMap(row => row.dates ? [{ row, iso: nextDate(row) ?? "" }] : []).filter(item => item.iso).sort((a, b) => a.iso.localeCompare(b.iso))[0];
  return <section className="calm"><h1 tabIndex={-1}>Nothing waits for you. <span>{running.length ? `${count(running.length, "agreement runs", "agreements run")} without you.` : "All is done."}</span></h1><p>{soon ? <>The next date is {day(soon.iso)}, for “{soon.row.title}”. </> : ""}Vector writes to you when somebody delivers, objects or needs a decision.</p><div className="lead-act"><Button look="main" onClick={() => go("/agreements/new", "open")}>Write a new agreement</Button><Button onClick={() => go("/explore")}>Find open work</Button></div></section>;
}

function Loading() {
  return <div className="loading" role="status"><span className="sr">Loading your agreements</span><section className="lead" aria-hidden="true"><div className="lead-line"><i className="bone" style={{ width: 92, height: 92, borderRadius: 46 }} /></div><div className="lead-say"><i className="bone" style={{ width: "86%", height: 46 }} /><i className="bone" style={{ width: "64%", height: 46 }} /><i className="bone" style={{ width: "74%" }} /></div><div className="lead-works" data-count={2}><div><i className="bone" style={{ height: 270 }} /></div><div><i className="bone" style={{ height: 270 }} /></div></div></section>
    <div className="board" aria-hidden="true" style={{ "--row": "62px" } as CSSProperties}><ul className="board-list">{[62, 48, 70, 55, 60].map(width => <li key={width}><div className="board-name"><i className="bone" style={{ width: `${width}%` }} /><i className="bone" style={{ width: `${width - 20}%`, height: 11 }} /></div><i className="bone" style={{ height: 3 }} /><i className="bone" /></li>)}</ul></div></div>;
}

const KEEP = "vector-prototype/board", FIRST: Look = { group: "all", order: "next", by: "stage", tight: false, find: "" };
export function Workspace() {
  const store = useStore(), person = usePerson(), rows = useMemo(() => rowsOf(person, store), [person, store]), items = useMemo(() => store.view === "empty" ? [] : waitingFor(person, store), [person, store]);
  const [look, setLook] = useState<Look>(() => { try { return { ...FIRST, ...JSON.parse(window.localStorage.getItem(KEEP) ?? "{}"), find: "" }; } catch { return FIRST; } });
  const onLook = useCallback((change: Partial<Look>) => setLook(from => { const to = { ...from, ...change }; try { window.localStorage.setItem(KEEP, JSON.stringify({ order: to.order, by: to.by, tight: to.tight })); } catch { /* Works without it. */ } return to; }), []);
  if (store.view === "loading") return <main id="main"><Loading /></main>;
  if (store.view === "offline") return <main id="main"><Offline what="Your agreements could not be loaded." /></main>;
  const verb = (row: Row) => { const item = items.find(each => each.id === row.id); return item ? { text: item.verb, to: item.to } : null; };
  return <main id="main" className="workspace">{items.length ? <Now items={items} person={person} /> : rows.length ? <Calm rows={rows} /> : <Fresh person={person} />}{rows.length > 0 && <Board rows={rows} look={look} onLook={onLook} verb={verb} />}{store.view === "many" && <p className="many">38 of these agreements are invented, only to show how a long list works. <button type="button" className="inline" onClick={() => set({ view: "ready" })}>Show the recorded ones only</button></p>}</main>;
}
