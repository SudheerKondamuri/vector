import { useState } from "react";
import { set, useStore, type Person } from "../data";
import { count, lower } from "../lib/say";
import { go, Link } from "../router";
import { amount, Button } from "../ui/kit";
import { Lead, type Work } from "../ui/lead";

/** A new account: what to do first, and real work to read right away. */
export function Fresh({ person }: { person: Person }) {
  const { intent, wallet, key, brief } = useStore(), give = intent === "give";
  const left = [intent === "agent" && !key && "give your agent a key", intent && !wallet && (give ? "link the wallet that pays" : intent === "review" ? "link the wallet you sign with" : "say where rewards go")].filter(Boolean) as string[];
  const [first, then] = !intent ? ["Nothing runs yet.", "What do you want to start with?"] : give && !brief ? ["Write your first brief.", "One sentence is enough to begin."]
    : left.length ? [intent === "agent" ? "Your agent can start soon." : "You are almost ready.", `Still to do: ${left.join(", ")}.`] : intent === "review" ? ["You are ready to review.", "You hear from us when somebody asks you."] : [intent === "agent" ? "Your agent can start." : "You can start.", "Choose a first agreement."];
  const setup = !intent || (give && !brief) || left.length > 0, open = person.open.slice(0, 2);
  const works: Work[] = give ? [{ id: "brief", free: true, sign: "free", holds: ["none"], node: <Link to="/onboarding/give" move="enter" className="sheet page page-wide"><h3>What do you need?</h3><ul className="sheet-missing"><li>Why you need it, and who will use it</li><li>What to deliver</li><li>How you recognise good work</li><li>What it pays, and by when</li></ul></Link> }]
    : open.map(item => ({ id: item.id, free: true, sign: "free", holds: item.criteria.map(() => "none" as const), node: <Link to={`/agreements/${item.id}/terms`} move="open" className="sheet page"><h3>{item.title}</h3><p className="sheet-note">{amount(item.reward)} {item.reward.symbol}, {lower(count(item.availableSlots, "place", "places"))} free</p><div className="prose">{item.objective.split("\n\n").map(part => <p key={part}>{part}</p>)}</div></Link> }));
  return (
    <Lead label="Your start" print={null} name={give ? "Your first agreement" : "Open work, ready to read"} pays="" works={works}>
      <h1 tabIndex={-1}>{first} <span>{then}</span></h1>
      <p>{give ? "Vector asks you what is missing. Nobody sees the brief before you publish it, and you pay only when you do." : "These agreements are open now. You can read every word of the terms before you decide anything."}</p>
      <div className="lead-act"><Button look="main" onClick={() => go(setup ? `/onboarding${intent ? `/${intent}` : ""}` : "/explore", "enter")}>{!intent ? "Choose how to start" : give && !brief ? "Write it now" : left.length ? "Go on" : "See all open work"}</Button>{setup && !give && <Button onClick={() => go("/explore")}>See all open work</Button>}</div>
    </Lead>
  );
}

/** The service does not answer. The line that leads here is cut, and closes while Vector tries again. */
export function Offline({ what }: { what: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <section className="calm offline" data-busy={busy || undefined}>
      <svg className="cut" viewBox="0 0 1200 120" aria-hidden="true">{[0, 1, 2, 3].map(index => <g key={index}><path d={`M0 ${50 + index * 5}H${470 - index * 34}`} /><path d={`M1200 ${50 + index * 5}H${690 + index * 26}`} /><path className="mend" pathLength={1} d={`M${470 - index * 34} ${50 + index * 5}H${690 + index * 26}`} /></g>)}</svg>
      <h1 tabIndex={-1}>Vector cannot be reached. <span>{what}</span></h1><p>You are still signed in. As soon as the service answers, everything is where it was.</p>
      <div className="lead-act"><Button look="main" busy={busy} onClick={() => { setBusy(true); window.setTimeout(() => { setBusy(false); set({ view: "ready" }); }, 1100); }}>{busy ? "Trying again…" : "Try again"}</Button></div>
    </section>
  );
}
