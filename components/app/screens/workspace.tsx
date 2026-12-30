import { useCallback, useState, type CSSProperties } from "react";
import { hrefOf, nextDate, verbOf, type Lists, type Row } from "@/lib/app-data/board";
import { vectorApi } from "@/lib/app-data/client";
import { useLive } from "@/lib/app-data/live";
import { amount, count, day, lower } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { useLists } from "../lists";
import { go, Link, useRoute, useTitle } from "../route";
import { useStart } from "../start";
import { useKeys } from "../ui/agent";
import { Board, type Look } from "../ui/board";
import { useSettled } from "../ui/field";
import { Button } from "../ui/kit";
import { Lead, type Work } from "../ui/lead";
import { Paper } from "../ui/preview";
import { Offline } from "./states";
import { Now } from "./waiting";

/** Nothing waits: what happens next by itself, and what could be done. */
function Calm({ rows, now }: { rows: Row[]; now: number }) {
  const running = rows.filter(row => row.group === "running"), drafts = rows.filter(row => row.group === "draft"), soon = running.flatMap(row => { const iso = nextDate(row, now); return iso ? [{ row, iso }] : []; }).sort((a, b) => a.iso.localeCompare(b.iso))[0];
  // Nobody waits for these, so they are only mentioned.
  const also = running.flatMap(row => row.items.slice(0, 1).map(item => ({ row, item }))).slice(0, 3);
  return (
    <section className="calm">
      <h1 tabIndex={-1}>Nothing waits for you. <span>{running.length ? `${count(running.length, "agreement runs", "agreements run")} without you.` : drafts.length ? `${count(drafts.length, "draft is", "drafts are")} unfinished.` : "All is done."}</span></h1>
      <p>{soon && <>The next date is {day(soon.iso, now)}, for “{soon.row.title}”. </>}Vector tells you when somebody delivers, objects or needs a decision.</p>
      {also.length > 0 && <p className="calm-also">You could already do this: {also.map(({ row, item }, index) => <span key={row.id}>{index > 0 && ", "}<Link className="inline" to={hrefOf(item)} move="open">{lower(verbOf(item, row.line))}</Link> in “{row.title}”</span>)}.</p>}
      <div className="lead-act"><Button look="main" onClick={() => go("/agreements/new", "open")}>Write a new agreement</Button><Button onClick={() => go("/explore")}>Find open work</Button></div>
    </section>
  );
}

/** A new account: what to do first, and real work to read right away. */
function Fresh() {
  const { user, wallet, walletError } = useVectorApp(), { intent } = useStart(user?.id), give = intent === "give";
  const offers = useLive("open-work", () => vectorApi.listDiscoveryTasks({ open: true, limit: 2 }), { fresh: 60_000 }), open = offers.data?.tasks, { active, error: keyError } = useKeys({ wanted: intent === "agent" });
  const linked = Boolean(wallet?.address);
  const unknown = intent && !give && (!wallet || (intent === "agent" && !active));
  const failed = walletError || (intent === "agent" && keyError);
  const left = [active && !active.length && "give your agent a key", intent === "review" && !user?.reviews && "get the right to review", intent && !linked && (give ? "link the wallet that pays" : intent === "review" ? "link the wallet you sign with" : "say where rewards go")].filter(Boolean) as string[];
  const [first, then] = !intent ? ["Nothing runs yet.", "What do you want to start with?"] : give ? ["Write your first agreement.", "One sentence is enough to begin."]
    : unknown ? [failed ? "Your setup could not be checked." : "Checking your setup.", failed ? "Open the first steps to try again." : "This takes a moment."] : left.length ? [intent === "agent" ? "Your agent can start soon." : "You are almost ready.", `Still to do: ${left.join(", ")}.`] : intent === "review" ? ["You are ready to review.", "You hear from us when somebody asks you."] : [intent === "agent" ? "Your agent can start." : "You can start.", "Choose a first agreement."];
  const setup = !intent || give || Boolean(unknown) || left.length > 0, blank = (title: string, missing: string[], to: string): Work => ({ id: "brief", free: true, sign: "free", holds: ["none"], node: <Paper to={to} move="enter" wide><h3>{title}</h3><ul className="sheet-missing">{missing.map(each => <li key={each}>{each}</li>)}</ul></Paper> });
  const works: Work[] = give || open?.length === 0 ? [blank("What do you need?", ["Why you need it, and who will use it", "What to deliver", "How you recognise good work", "What it pays, and by when"], "/onboarding/give")]
    : (open ?? []).map(item => ({ id: item.id, free: true, sign: "free", holds: item.criteria.map(() => "none" as const), node: <Paper to={`/agreements/${item.id}/terms`}><h3>{item.title}</h3><p className="sheet-note">{amount(item.reward)} {item.reward.symbol}, {lower(count(item.availableSlots, "place"))} free</p><div className="prose">{item.objective.split(/\n{2,}/).map((part, index) => <p key={index}>{part}</p>)}</div></Paper> }));
  return (
    <Lead label="Your start" print={null} name={give || open?.length === 0 ? "Your first agreement" : "Open work, ready to read"} pays="" works={works}>
      <h1 tabIndex={-1}>{first} <span>{then}</span></h1>
      <p>{give ? "Vector asks you what is missing. Nobody sees it before you publish it, and you pay only when you do." : offers.error ? <>Open work could not be refreshed. <button type="button" className="inline" onClick={() => void offers.again()}>Try again</button></> : !open ? "Looking for open work…" : open.length === 0 ? "No work is open right now. You can write an agreement yourself, or come back later." : "These agreements are open now. You can read every word of the terms before you decide anything."}</p>
      <div className="lead-act"><Button look="main" onClick={() => go(setup ? `/onboarding${intent ? `/${intent}` : ""}` : "/explore", "enter")}>{!intent ? "Choose how to start" : give ? "Write it now" : setup ? "Go on" : "See all open work"}</Button>{setup && !give && <Button onClick={() => go("/explore")}>See all open work</Button>}</div>
    </Lead>
  );
}

function Loading() {
  return <div className="loading" role="status"><span className="sr">Loading your agreements</span><section className="lead" aria-hidden="true"><div className="lead-line"><i className="bone" style={{ width: 92, height: 92, borderRadius: 46 }} /></div><div className="lead-say"><i className="bone" style={{ width: "86%", height: 46 }} /><i className="bone" style={{ width: "64%", height: 46 }} /><i className="bone" style={{ width: "74%" }} /></div><div className="lead-works" data-count={2}><div><i className="bone" style={{ height: 270 }} /></div><div><i className="bone" style={{ height: 270 }} /></div></div></section>
    <div className="board" aria-hidden="true" style={{ "--row": "62px" } as CSSProperties}><ul className="board-list">{[62, 48, 70, 55, 60].map(width => <li key={width}><div className="board-name"><i className="bone" style={{ width: `${width}%` }} /><i className="bone" style={{ width: `${width - 20}%`, height: 11 }} /></div><i className="bone" style={{ height: 3 }} /><i className="bone" /></li>)}</ul></div></div>;
}

/** What concerns every agreement of the account. */
function Notes({ lists, away, now }: { lists: Lists; away: boolean; now: number }) {
  const { wallet } = useVectorApp(), { restored, incomplete } = lists.inbox;
  const notes = [
    away && <li key="away" data-tone="warn">Vector does not answer right now. This is what it said last.</li>,
    restored && <li key="restored" data-tone="warn"><strong>Some records are missing.</strong> {restored.text} It concerns {day(restored.from, now)} to {day(restored.until, now)}.</li>,
    wallet?.change && <li key="wallet">Your wallet is being replaced. New agreements wait until {day(wallet.change.effectiveAt, now)}. <Link className="inline" to="/settings#wallet">See the change, or cancel it</Link></li>,
    incomplete && <li key="incomplete">Only your 100 newest running agreements are looked at for what waits. The list below has all of them.</li>,
  ].filter(Boolean);
  return notes.length ? <ul className="notes" role="status">{notes}</ul> : null;
}

const KEEP = "vector:board", FIRST: Look = { group: "all", order: "next", by: "stage", tight: false, role: "all", find: "" };
const kept = (): Look => { try { return { ...FIRST, ...JSON.parse(window.localStorage.getItem(KEEP) ?? "{}"), group: "all", role: "all", find: "" }; } catch { return FIRST; } };
export default function Workspace() {
  const { rows, data, error, away, again, now } = useLists({ every: 60_000, fresh: 15_000 }), [look, setLook] = useState<Look>(kept);
  const onLook = useCallback((change: Partial<Look>) => setLook(from => { const to = { ...from, ...change }; try { window.localStorage.setItem(KEEP, JSON.stringify({ order: to.order, by: to.by, tight: to.tight })); } catch { /* Works without it. */ } return to; }), []);
  const { path } = useRoute();
  useTitle(path === "/activity" ? "What happened" : "Workspace"); useSettled(Boolean(rows));
  if (!rows || !data) return <main id="main">{error ? <Offline what="Your agreements could not be loaded." retry={again} /> : <Loading />}</main>;
  // An unfinished draft stands at the top only while there is nothing else.
  const waiting = rows.filter(row => row.turn).map(row => ({ row, item: row.items.find(item => item.expected)! })), draft = !waiting.length && rows.every(row => row.group === "draft") ? rows.flatMap(row => row.items.slice(0, 1).map(item => ({ row, item }))) : [], top = waiting.length ? waiting : draft;
  const verb = (row: Row) => row.items.length ? { text: verbOf(row.items[0], row.line, row.place?.changesRequested), to: hrefOf(row.items[0]) } : null;
  return <main id="main" className="workspace"><Notes lists={data} away={away} now={now} />{top.length ? <Now rows={top} now={now} /> : rows.length ? <Calm rows={rows} now={now} /> : <Fresh />}{rows.length > 0 && <Board rows={rows} look={look} onLook={onLook} verb={verb} now={now} />}</main>;
}
