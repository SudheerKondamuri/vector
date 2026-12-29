import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { InboxItem } from "@/lib/app-data/types";
import { go, Link } from "../router";
import { file, now, usePerson, useStore, type Person } from "../data";
import { count, date, day, lower, noun, rowsOf, shortDate, type Row } from "../lib/say";
import { Button, Money, Say } from "../ui/kit";
import { CourseHead, CourseLine } from "../ui/lines";
import { Change, Delivered, Design } from "../ui/sheet";
import { Fresh, Offline } from "./fresh";
import { participantName } from "@/lib/app-data/selectors";
import type { Terms } from "../data";

interface Waiting { id: string; label: string; due: string | null; people: number; first: string; then: string; text: string; verb: string; to: string; light: string; table: ReactNode }

const PAPER = "#aebbe6";
const sentence = (text: string) => text.split(/(?<=[.?!])\s/)[0];

/** Everything that waits for this person, one entry for each task, with the work itself. */
function waitingFor(person: Person, brief: string | null): Waiting[] {
  const tasks = new Map<string, InboxItem>();
  for (const item of person.inbox) if (!tasks.has(item.taskId)) tasks.set(item.taskId, item);
  const list = [...tasks.values()].map((item): Waiting => {
    const id = item.taskId, terms = person.terms[id], review = person.reviews[id], [one, many] = noun(terms), to = (stage: string) => `/agreements/${id}/${stage}`, base = { id, due: item.due, people: 0, light: PAPER };
    const by = item.due ? day(item.due) : "";
    if (item.action === "judge" || item.action === "choose-winner") {
      const entries = review.candidates, pictures = terms.deliverables.some(each => each.name === "design.png"), tone = pictures ? /fill="(#[0-9a-f]{6})"/i.exec(file(`${entries[0].id}/design.svg`) ?? "")?.[1] : undefined;
      return { ...base, people: entries.length, light: tone ?? PAPER, label: `${entries.length} ${entries.length === 1 ? one : many}`, first: `${count(entries.length, `${one} is`, `${many} are`)} in.`, then: `Choose the ${entries.length === 2 ? "better" : "best"} one.`,
        text: `${item.title}. If you do not decide by ${date(item.due!)}, an independent reviewer does.`, verb: `Compare the ${many}`, to: to("decision"),
        table: pictures ? <div className="table-designs">{entries.map(entry => <Link key={entry.id} to={`${to("decision")}?entry=${entry.id}`} move="open"><span className="grow" data-grow={`${entry.id}@${id}`}><Design id={entry.id} alt={`Design by ${participantName(review, entry.id)}`} /></span><span className="ticket"><Design id={entry.id} small alt="" />{participantName(review, entry.id)}</span></Link>)}<p>Below each design is its size on a ticket, five millimetres.</p></div>
          : <div className="table-pages">{entries.map(entry => <Link key={entry.id} to={`${to("decision")}?entry=${entry.id}`} move="open" className="sheet" data-grow={`${entry.id}@${id}`} aria-label={`The ${one} by ${participantName(review, entry.id)}`}><Delivered id={entry.id} name={terms.deliverables[0].name} /></Link>)}</div> };
    }
    if (item.action === "choose-participant") {
      const offers = person.proposals[id];
      return { ...base, people: offers.length, label: `${offers.length} offers`, first: `${count(offers.length, "person wants", "people want")} this work.`, then: "Choose who does it.", text: `${item.title}. Nobody can start before you choose, and the offers end on ${date(item.due!)}.`, verb: "Read the offers", to: to("work"),
        table: <div className="table-pages">{offers.map(offer => <Link key={offer.id} to={`${to("work")}?entry=${offer.id}`} move="open" className="sheet" data-grow={`${offer.id}@${id}`}><h2>{offer.participant}</h2><p className="sheet-note">{offer.record.won ? `Won ${offer.record.won} of ${offer.record.submitted} tasks here` : `Delivered ${offer.record.submitted} times here, won none yet`}</p><div className="prose">{offer.message.split("\n\n").map(part => <p key={part}>{part}</p>)}</div></Link>)}</div> };
    }
    if (item.action === "resubmit") {
      const own = review.candidates.find(each => each.id === review.ownSubmission)!, failed = own.outcomes.filter(each => each.status === "failed").length, changes = person.submissions[own.id]?.changes ?? [];
      return { ...base, people: 1, label: `1 ${one} to improve`, light: "#8fa0dd", first: `Your ${one} fails ${lower(count(failed, "check"))}.`, then: "You can send one more.", text: `${item.title}. The new version replaces this one if you send it by ${by}.`, verb: "See what failed", to: to("checks"),
        table: <div className="table-code"><div className="sheet"><h2>{changes[0]?.path}</h2><Change id={own.id} path={changes[0]?.path ?? ""} /></div></div> };
    }
    if (item.action === "rule") {
      const dispute = review.disputes.find(each => !each.outcome)!, said = review.audit?.decisions.find(each => each.subject === `${dispute.submissionId}/${dispute.criterion}`);
      return { ...base, people: 2, label: "1 objection", first: "A rejection is disputed.", then: "Read both sides.", text: `${item.title} If nobody rules before ${by}, the rejection stands.`, verb: "Open the case", to: to("objections"),
        table: <div className="table-sides"><blockquote className="sheet"><p>{said?.reason}</p><footer>The sponsor rejects the report</footer></blockquote><blockquote className="sheet"><p>{dispute.reason}</p><footer>{participantName(review, dispute.submissionId)} objects</footer></blockquote></div> };
    }
    if (item.action === "accept-appointment") return { ...base, people: 1, label: "1 request", first: "You are asked to review.", then: "Read the terms, then answer.", text: `${item.title}. The task cannot open before you say yes or no.`, verb: "Read the agreement", to: to("terms"), table: <div className="table-pages"><Link to={to("terms")} move="open" className="sheet"><h2>{terms.title}</h2><div className="prose"><p>{terms.objective}</p><p>{terms.scope}</p></div><ul className="sheet-checks">{terms.criteria.map(each => <li key={each.id}>{each.description}</li>)}</ul></Link></div> };
    const draft = (terms as unknown as { draft?: { title: string; objective?: string } }).draft;
    return { ...base, label: "1 draft", first: "One draft is unfinished.", then: "Say how you will recognise good work.", text: `${item.title}. Nobody sees it before you publish it.`, verb: "Go on writing", to: to("terms"),
      table: <div className="table-pages"><Link to={to("terms")} move="open" className="sheet"><h2>{draft?.title}</h2><div className="prose"><p>{draft?.objective}</p></div><ul className="sheet-missing"><li>What to deliver</li><li>How it is checked</li><li>What it pays, and by when</li></ul></Link></div> };
  });
  if (brief) list.push({ id: "local", label: "1 draft", due: null, people: 0, light: PAPER, first: "Your first brief is started.", then: "Say how you will recognise good work.", text: `${brief} Nobody sees it before you publish it.`, verb: "Go on writing", to: "/agreements/local/terms", table: <div className="table-pages"><Link to="/agreements/local/terms" move="open" className="sheet"><h2>{brief}</h2><ul className="sheet-missing"><li>What to deliver</li><li>How it is checked</li><li>What it pays, and by when</li></ul></Link></div> });
  const soon = (item: Waiting) => item.due && Date.parse(item.due) - now < 86_400_000 ? 0 : 1;
  // First what is due within a day, then where most people wait for an answer.
  return list.sort((a, b) => soon(a) - soon(b) || b.people - a.people || (a.due ?? "9").localeCompare(b.due ?? "9"));
}

function Stage({ items }: { items: Waiting[] }) {
  const [at, setAt] = useState(0), index = Math.min(at, items.length - 1), item = items[index];
  function step(event: KeyboardEvent) {
    const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1 : null;
    if (next === null || !items[next]) return;
    event.preventDefault(); setAt(next); window.document.getElementById(`waits-${items[next].id}`)?.focus();
  }
  return (
    <section className="stage" style={{ "--light": item.light } as CSSProperties} aria-label="What waits for you">
      <div className="stage-in" key={item.id} role="tabpanel" id="waits" aria-labelledby={`waits-${item.id}`}>
        <div className="stage-say"><Say first={item.first} then={item.then} /><p>{item.text}</p><div><Button look="main" onClick={() => go(item.to, "open")}>{item.verb}</Button></div></div>
        <div className="stage-table">{item.table}</div>
      </div>
      {items.length > 1 && <div className="queue" role="tablist" aria-label="Everything that waits for you" onKeyDown={step}>{items.map((each, position) => (
        <button key={each.id} type="button" role="tab" id={`waits-${each.id}`} aria-selected={position === index} aria-controls="waits" tabIndex={position === index ? 0 : -1} onClick={() => setAt(position)}><i aria-hidden="true" /><strong>{each.label}</strong><small>{each.due ? `by ${shortDate(each.due)}` : "no date"}</small></button>
      ))}</div>}
    </section>
  );
}

const GROUPS = [["all", "All"], ["turn", "Your move"], ["done", "Finished"]] as const;
export function Tasks({ rows }: { rows: Row[] }) {
  const [group, setGroup] = useState<typeof GROUPS[number][0]>("all");
  const shown = rows.filter(row => group === "all" || (group === "turn" ? row.turn : row.phase === "paid"));
  return (
    <section className="tasks" aria-labelledby="tasks-title">
      <header><h2 id="tasks-title">Your tasks</h2><div className="tabs" role="group" aria-label="Which tasks">{GROUPS.map(([id, label]) => <button key={id} type="button" aria-pressed={group === id} onClick={() => setGroup(id)}>{label}</button>)}</div><CourseHead /></header>
      {!shown.length ? <p className="tasks-none">{group === "turn" ? "Nothing waits for you." : "Nothing is finished yet."}</p> : <ul>{shown.map((row, order) => (
        <li key={row.id} data-turn={row.turn || undefined}>
          <div className="task-name"><Link to={`/agreements/${row.id}`} move="open"><strong>{row.title}</strong></Link><p>{row.says}</p></div>
          <CourseLine course={row.course} order={order} grow={`course@${row.id}`} />
          <div className="task-pays">{row.reward ? <><Money reward={row.reward} /><small>{row.funds}</small></> : <small>no reward yet</small>}</div>
        </li>
      ))}</ul>}
    </section>
  );
}

function Loading() {
  return <div className="loading" role="status"><span className="sr">Loading your tasks</span><div className="stage" aria-hidden="true"><div className="stage-in"><div className="stage-say"><i className="bone" style={{ width: "72%", height: 44 }} /><i className="bone" style={{ width: "88%", height: 44 }} /><i className="bone" style={{ width: "64%" }} /></div><div className="table-pages"><i className="bone paper-bone" /><i className="bone paper-bone" /></div></div></div>
    <div className="tasks" aria-hidden="true"><ul>{[62, 48, 70, 55].map(width => <li key={width}><div className="task-name"><i className="bone" style={{ width: `${width}%` }} /><i className="bone" style={{ width: `${width - 20}%`, height: 12 }} /></div><div className="course bone-line" /><i className="bone" style={{ width: 70 }} /></li>)}</ul></div></div>;
}

/** Nothing waits: what runs, and when Vector writes. */
function Calm({ rows }: { rows: Row[] }) {
  const running = rows.filter(row => row.phase !== "paid" && row.phase !== "draft").length;
  return <section className="state"><Say first="Nothing waits for you." then={running ? `${count(running, "task is", "tasks are")} running.` : "All is done."} /><p>Vector writes to you when somebody delivers, objects or needs a decision.</p></section>;
}

export function Workspace() {
  const store = useStore(), person = usePerson(), rows = useMemo(() => rowsOf(person, store), [person, store]), items = useMemo(() => store.view === "empty" ? [] : waitingFor(person, store.who === "new" ? store.brief : null), [person, store]);
  if (store.view === "loading") return <main id="main"><Loading /></main>;
  if (store.view === "offline") return <main id="main"><Offline what="Your tasks could not be loaded." /></main>;
  return <main id="main">{items.length ? <Stage items={items} /> : rows.length ? <Calm rows={rows} /> : <Fresh person={person} />}{rows.length > 0 && <Tasks rows={rows} />}</main>;
}

export type { Terms };
