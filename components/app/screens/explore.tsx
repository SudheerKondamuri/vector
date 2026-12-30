import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { vectorApi, VectorApiError } from "@/lib/app-data/client";
import { addressOf, ANY, askedIn, briefly, CHECKED, FIRST, isExact, isNarrow, mineIn, PART, paysFor, placesDrawn, placesText, queryOf, WINNER, WORK, type Asked, type Mine } from "@/lib/app-data/explore";
import { fileTitle, how, wins } from "@/lib/app-data/judge";
import { onForget, useLive, useNow } from "@/lib/app-data/live";
import { PERSON } from "@/lib/app-data/course";
import type { DiscoveryTask } from "@/lib/app-data/types";
import { count, day, lower, span } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { foresee } from "../facts";
import { useLists } from "../lists";
import { go, Link, rename, useRoute, useTitle } from "../route";
import { startOf } from "../ui/contract";
import { Evidence } from "../ui/evidence";
import { Button, Money, Pick } from "../ui/kit";
import { Seal } from "../ui/seal";
import { Notice, Offline } from "./states";

interface Page { tasks: DiscoveryTask[]; nextCursor: string | null }
/** What somebody had in front of them when they left, for when they come back: how far they had looked, and at what. */
let before: { at: string; near: string; more: Page | null } | null = null;
onForget(() => { before = null; });

/** The places of an agreement as short lines: a taken one is drawn, a free one is dotted. */
function Places({ task }: { task: DiscoveryTask }) {
  const { all, free } = placesDrawn(task);
  return <svg className="places" width="34" height={all * 5} aria-hidden="true">{Array.from({ length: all }, (_, index) => { const y = index * 5 + 2.5; return <g key={index} data-free={index >= all - free || undefined}><path d={`M1 ${y}H26`} /><circle cx="30" cy={y} r="1.9" /></g>; })}</svg>;
}

const YOURS = { sponsor: "This is your own agreement.", reviewer: "You are a reviewer of this one.", place: "You take part in this one.", offer: "You offered to do this one." };
function foot({ policies, availableSlots: free }: DiscoveryTask, mine: Mine, visitor: boolean) {
  if (mine) return YOURS[mine];
  const mode = policies?.participation.mode;
  if (mode === "assigned") return free ? "The sponsor chooses one person from the offers." : "The sponsor chose somebody. It opens again if they do not deliver.";
  return !free ? "No place is free now. One becomes free again when somebody gives it back or runs out of time." : visitor ? "You can read all of it without an account." : `${count(free, "place is", "places are")} free. Reading costs nothing.`;
}

/** What one has to know before reading everything. */
function Brief({ task, mine, now, visitor }: { task: DiscoveryTask; mine: Mine; now: number; visitor: boolean }) {
  const { criteria, policies } = task, most = criteria.length > 7 ? 6 : 7, begin = startOf(task), taking = policies?.participation, held = taking?.reservationSeconds ? span(taking.reservationSeconds) : null;
  return (
    <article className="sheet brief" aria-label={task.title}>
      <header><h2>{task.title}</h2><Seal print={task.manifestHash} size={92} /></header>
      {briefly(task.objective).map((part, index) => <p key={index} className="brief-why typed">{part}</p>)}
      <ol className="contract-needs">{criteria.slice(0, most).map(item => <li key={item.id} data-place={item.id} data-at="12" data-person={item.method === PERSON || undefined}><p>{item.description}</p><small>{how(item)}</small></li>)}</ol>
      {criteria.length > most && <p className="brief-rest">and {lower(count(criteria.length - most, "more requirement"))}</p>}
      <dl>
        {begin && <div><dt>You start from</dt><dd>{begin}</dd></div>}
        <div><dt>You deliver</dt><dd>{task.deliverables.map((item, index) => <span key={item.name}>{index > 0 && ", "}{item.format === "change-set" ? "changes to the attached project" : fileTitle(item)}</span>)}</dd></div>
        <div><dt>By</dt><dd>{day(task.submissionDeadline, now)}</dd></div>
        <div><dt>You take part</dt><dd>{taking?.mode === "assigned" ? "with an offer" : taking?.mode === "claim" ? "alone, if you are first" : "by taking a place"}{held && `. ${taking?.mode === "assigned" ? "If you are chosen, you" : "You"} then have ${held}.`}</dd></div>
        <div><dt>Who wins</dt><dd>{wins(task)}</dd></div>
      </dl>
      <footer><Button look="main" onClick={() => go(`/agreements/${task.id}${mine ? "" : "/terms"}`, "open")}>{mine ? "Go to it" : "Read the terms"}</Button><p>{foot(task, mine, visitor)}</p></footer>
    </article>
  );
}

const Bones = () => <div className="loading" role="status"><span className="sr">Loading open work</span>{[62, 70, 56, 66].map(width => <div key={width} className="offer-bone" aria-hidden="true"><i className="bone" style={{ width: 52, height: 52, borderRadius: 26 }} /><div><i className="bone" style={{ width: `${width}%`, height: 19 }} /><i className="bone" style={{ width: `${width + 18}%`, height: 13 }} /></div></div>)}</div>;

/** The words to look for, and the second sentence for whoever wants to be more exact. */
function Look({ asked, ask }: { asked: Asked; ask: (change: Partial<Asked>) => void }) {
  const [words, setWords] = useState(asked.find), [more, setMore] = useState(isExact(asked)), field = useRef<HTMLInputElement>(null), latest = useRef(ask);
  useEffect(() => { latest.current = ask; });
  // Not one question for every letter.
  useEffect(() => { if (words.trim() === asked.find.trim()) return; const timer = window.setTimeout(() => latest.current({ find: words }), 350); return () => window.clearTimeout(timer); }, [words, asked.find]);
  // The address can also change from outside, with the browser's back or a link.
  const [last, setLast] = useState(asked.find);
  if (last !== asked.find) { setLast(asked.find); if (words.trim() !== asked.find.trim() && document.activeElement !== field.current) setWords(asked.find); }
  function now(event: FormEvent) { event.preventDefault(); ask({ find: words }); }
  return (
    <form className="look" role="search" onSubmit={now}>
      <label className="board-find look-find"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5L14 14" /></svg><input ref={field} type="search" value={words} maxLength={200} placeholder="Words in the terms" aria-label="Words in the terms" onChange={event => setWords(event.target.value)} onKeyDown={event => { if (event.key === "Escape" && words) { event.preventDefault(); setWords(""); } }} /></label>
      <button type="button" className="exact" aria-expanded={more} onClick={() => setMore(!more)}>More exactly</button>
      {more && <p className="look-more">It is checked <Pick label="Who checks it" value={asked.checked} options={CHECKED} onChange={checked => ask({ checked })} />. I work <Pick label="How I take part" value={asked.part} options={PART} onChange={part => ask({ part })} />. The winner is found <Pick label="How the winner is found" value={asked.winner} options={WINNER} onChange={winner => ask({ winner })} />. Show the ones <Pick label="Free places" value={asked.free ? "free" : "all"} options={{ all: "with or without a free place", free: "with a free place" }} onChange={free => ask({ free: free === "free" })} />.</p>}
    </form>
  );
}

/** Open work. The heading is the question, the list is on the left, and the chosen agreement lies open on the right. */
export default function Explore() {
  const { query } = useRoute(), { user } = useVectorApp(), now = useNow(), asked = useMemo(() => askedIn(query), [query]), at = addressOf(asked), list = useRef<HTMLUListElement>(null);
  // An amount in the address needs the decimals of the token.
  const token = useLive("capabilities", vectorApi.listCapabilities, { fresh: 600_000 }), decimals = token.data?.token.decimals ?? null, wait = asked.pays !== ANY.pays && decimals === null;
  const live = useLive<Page>(wait ? null : `open-work:${at}`, () => vectorApi.listDiscoveryTasks(queryOf(asked, decimals)), { every: 45_000, fresh: 10_000 });
  const { rows } = useLists({ wanted: Boolean(user) });
  const back = before?.at === at ? before : null, [near, setNear] = useState(back?.near ?? ""), [more, setMore] = useState<{ at: string; page: Page } | null>(back?.more ? { at, page: back.more } : null), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  // While the next answer comes, the last one stays where it is.
  const [last, setLast] = useState<Page | null>(live.data ?? null);
  if (live.data && live.data !== last) setLast(live.data);
  const page = live.data ?? (live.error && !live.away ? null : last), further = more?.at === at ? more.page : null, end = further ? further.nextCursor : page?.nextCursor ?? null;
  const tasks = useMemo(() => { const seen = new Set<string>(); return [...page?.tasks ?? [], ...further?.tasks ?? []].filter(item => Date.parse(item.submissionDeadline) > now && !seen.has(item.id) && seen.add(item.id)); }, [page, further, now]);
  const shown = tasks.find(item => item.id === near) ?? tasks[0], error = live.error ?? (wait ? token.error : null), narrow = isNarrow(asked), /** What stands there answers the question from before. */ old = !live.data && Boolean(page), late = old && !live.away;
  useTitle("Explore");

  const leaving = useRef(before);
  useEffect(() => { leaving.current = { at, near: shown?.id ?? "", more: further }; });
  useEffect(() => () => { before = leaving.current; }, []);
  // Whoever looks at one longer than in passing may open it, so it is there by then.
  useEffect(() => { if (!near || !shown || shown.id !== near) return; const timer = window.setTimeout(() => foresee(near), 250); return () => window.clearTimeout(timer); }, [near, shown]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || !["j", "k"].includes(event.key) || /^(INPUT|TEXTAREA|SELECT)$/.test((event.target as HTMLElement).tagName) || document.querySelector("dialog[open]")) return;
      const links = [...list.current?.querySelectorAll<HTMLElement>("h2 a") ?? []], spot = links.indexOf(document.activeElement as HTMLElement);
      links[Math.max(0, Math.min(links.length - 1, event.key === "j" ? spot + 1 : spot - 1))]?.focus();
    };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, []);

  const ask = (change: Partial<Asked>) => { setProblem(null); rename(addressOf({ ...asked, ...change })); };
  async function onward() {
    if (!end || busy) return;
    setBusy(true); setProblem(null);
    try { const next = await vectorApi.listDiscoveryTasks(queryOf(asked, decimals, end)); setMore({ at, page: { tasks: [...further?.tasks ?? [], ...next.tasks], nextCursor: next.nextCursor } }); }
    catch (failure) { setProblem(failure instanceof Error ? failure.message : "This did not work. Please try again."); }
    finally { setBusy(false); }
  }

  if (error && !page && (error instanceof VectorApiError ? error.status === 0 || error.status >= 500 : true)) return <main id="main"><Offline what="Open work could not be loaded." retry={async () => { await Promise.all([token.again(), live.again()]); }} /></main>;
  if (page && !tasks.length && !end && !narrow && !late) return <main id="main"><Notice title="Nothing is open now." then="Every place is taken or closed." actions={user ? <><Button look="main" onClick={() => go("/onboarding/agent", "enter")}>Get my agent ready</Button><Button onClick={() => go("/agreements/new", "open")}>Give work</Button></> : <><Button look="main" onClick={() => go("/agreements/new", "open")}>Give work</Button><Button onClick={() => go("/developers")}>How agents take part</Button></>}>Work appears here as soon as its reward is in escrow. Until then you can {user ? "get your agent ready, or give work yourself" : "give work yourself, or read how agents take part"}.</Notice></main>;
  return (
    <main id="main" className="explore">
      <h1 className="question" tabIndex={-1}>Show me <Pick label="Kind of work" value={asked.work} options={WORK} onChange={work => ask({ work })} /> that pays <span className="joined"><Pick label="Smallest reward" value={asked.pays} options={paysFor(asked.pays)} onChange={pays => ask({ pays: String(pays) })} />,</span> <Pick label="What comes first" value={asked.first} options={FIRST} onChange={first => ask({ first })} /> first.</h1>
      <Evidence cord from={1101} active={null} layout={`${shown?.id}${tasks.length}${isExact(asked)}`} ties={shown ? { [shown.id]: shown.criteria.map(item => item.id) } : {}}
        left={<>
          <Look asked={asked} ask={ask} />
          {live.away && page && <p className="look-away" role="status">Vector does not answer right now.{!old && " This is what it said last."}</p>}
          {!page ? error ? <p className="nothing" role="alert">{error instanceof Error ? error.message : "Open work could not be loaded."} <button type="button" className="inline" onClick={() => void live.again()}>Try again</button></p> : <Bones />
            : <div className="found" data-late={late || undefined} aria-busy={late}>
              {old ? <p className="explore-count" role="status">{live.away ? "These are the ones from before." : "Looking…"}</p>
                : <p className="explore-count" role="status">{!tasks.length ? end ? "The first ones have just closed. There are more to look through." : "Nothing like that is open now." : `${end ? `These are the first ${lower(count(tasks.length, "one", "of them"))}.` : narrow ? `${count(tasks.length, "open agreement fits", "open agreements fit")}.` : `${count(tasks.length, "agreement is", "agreements are")} open.`} ${tasks.length === 1 ? "Its reward is" : "The reward of each one is"} already in escrow.`}{!tasks.length && narrow && !end && <> <button type="button" className="inline" onClick={() => ask({ ...ANY, first: asked.first })}>Show all open work</button></>}</p>}
              {tasks.length > 0 && <ul ref={list} className="offers">{tasks.map(item => {
                const mine = mineIn(item, rows);
                return (
                  <li key={item.id} data-near={item === shown || undefined} data-from={item.id} onMouseEnter={() => setNear(item.id)} onFocus={() => setNear(item.id)}>
                    <span data-fly={`seal@${item.id}`}><Seal print={item.manifestHash} size={52} wires={4} /></span>
                    <div><h2><Link to={`/agreements/${item.id}${mine ? "" : "/terms"}`} move="open">{item.title}</Link></h2><p className="offer-why">{item.objective.trim().split("\n")[0]}</p><p className="offer-state"><Places task={item} />{placesText(item, mine, now)}</p></div>
                    <Money reward={item.reward} />
                  </li>
                );
              })}</ul>}
              {end && <Button className="onward" busy={busy} onClick={() => void onward()}>{tasks.length ? "Show more" : "Look further"}</Button>}
              {problem && <p className="problem" role="alert">{problem}</p>}
            </div>}
        </>}
        right={!page && !error ? <div className="brief-bone" aria-hidden="true"><i className="bone" /></div> : shown ? <Brief key={shown.id} task={shown} mine={mineIn(shown, rows)} now={now} visitor={!user} /> : null} />
    </main>
  );
}
