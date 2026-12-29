import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { set, usePerson, useStore } from "../data";
import { count } from "../lib/say";
import { fingerprint } from "../lib/seal";
import { steps as stepped, way, type Box, type Intent, type WaySign } from "../lib/scenes";
import { go, Link, useRoute } from "../router";
import { Brand } from "../shell";
import { Mark } from "../ui/cords";
import { useBoxes, useScene } from "../ui/field";
import { Button } from "../ui/kit";
import { KeyForm, Tell } from "./agent";
import { WalletForm } from "./wallet";

const INTENTS: Record<Intent, { choice: string; more: string; head: string; say: string }> = {
  give: { choice: "I have work to give", more: "People or their agents do it. You pay for one result.", head: "Write your first agreement.", say: "One sentence is enough to begin. You add the details afterwards." },
  agent: { choice: "My agent does the work", more: "Claude Code, Codex or your own. It stays on your computer.", head: "Get your agent ready.", say: "Three things, then it can start." },
  self: { choice: "I do the work myself", more: "Read, deliver files, get paid. No agent needed.", head: "Say where your rewards go.", say: "Then you choose your first agreement." },
  review: { choice: "Somebody asked me to review", more: "You decide when a sponsor and a participant disagree.", head: "Get ready to review.", say: "Two things before somebody can ask you." },
};
const ORDER = Object.keys(INTENTS) as Intent[];

const Sign = ({ sign: { x, y, sign, tall }, left, top }: { sign: WaySign; left: number; top: number }) => <g style={{ transform: `translate(${x - left}px, ${y - top}px)` }}>{sign === "you" ? <rect className="n-waiting n-you" x="-7" y={-(tall ?? 0) / 2 - 9} width="14" height={(tall ?? 0) + 18} rx="7" /> : <Mark sign={sign} k={1.7} tall={tall} />}</g>;

/** The signs and the words on the picture of the strands. */
function Way({ intent, box, print }: { intent: Intent; box: Box; print: string }) {
  const { signs, notes } = useMemo(() => way(intent, box, print), [intent, box, print]);
  return (
    <figure className="way-signs" key={intent} aria-label={INTENTS[intent].more}>
      <svg width={box.width} height={box.height} aria-hidden="true">{signs.map((item, index) => <Sign key={index} sign={item} left={box.x} top={box.y} />)}</svg>
      {notes.map(note => <span key={note.text} className="way-note" data-place={note.place} data-main={note.main || undefined} data-edge={note.x > box.x + box.width * .95 ? "end" : undefined} style={{ left: note.x - box.x, top: note.y - box.y, marginTop: note.far }}>{note.text}</span>)}
    </figure>
  );
}

const Brief = () => {
  const { brief } = useStore();
  if (brief) return <p>“{brief}” is saved as a draft. Nobody else can see it.</p>;
  return <form className="line-form" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const text = String(new FormData(event.currentTarget).get("brief")).trim(); if (text) set({ brief: text }); }}>
    <label htmlFor="brief">Say it in one sentence.</label><input id="brief" name="brief" className="wide" maxLength={120} required autoComplete="off" placeholder="Compare three parcel lockers for our shop front" /><Button type="submit" look="main">Save the draft</Button></form>;
};

/** `title` is the step in the list, `asks` what the page wants to know in it. */
interface StepOf { name: string; title: string; asks: string; done: string | null; body: ReactNode }
function useSteps(intent: Intent, onStay: (index: number | null) => void): StepOf[] {
  const { wallet, key, brief } = useStore(), { open } = usePerson();
  const pays: StepOf = { name: "wallet", title: intent === "give" ? "Link the wallet that pays" : intent === "review" ? "Link the wallet you sign with" : intent === "agent" ? "Say where its rewards go" : "Link your wallet", asks: intent === "give" ? "Which wallet pays?" : intent === "review" ? "Which wallet do you sign with?" : "Where should rewards go?", done: wallet && "Linked", body: <WalletForm pays={intent === "give"} /> };
  if (intent === "agent") return [{ name: "key", title: "Give your agent a key", asks: key ? "The key of your agent" : "What do you call this agent?", done: key ? "Made, not used yet" : null, body: <KeyForm label="Only you see this name." onMade={() => onStay(0)} onDone={() => onStay(null)} /> }, pays, { name: "tell", title: "Tell it what to do", asks: "Connect it, then say what to do", done: null, body: <><Tell /><p className="small">Vector sees your agent when it takes its first place. Until then nothing here can say that it is connected.</p></> }];
  if (intent === "give") return [{ name: "brief", title: "Say what you need", asks: "What do you need?", done: brief && "Saved as a draft", body: <Brief /> }, pays];
  if (intent === "self") return [pays, { name: "first", title: "Choose your first agreement", asks: `${count(open.length, "agreement is", "agreements are")} open now`, done: null, body: <><p>You read every word of the terms before you take a place.</p><div className="choices"><Button look="main" onClick={() => go("/explore", "enter")}>See open work</Button></div></> }];
  return [{ name: "right", title: "Get the right to review", asks: "Ask an administrator", done: null, body: <p>An administrator gives it to people, never to agents. Send yours the address of this account: <code>you@example.test</code>. Then sponsors can ask you, and you say yes or no each time.</p> }, pays];
}

/** The line comes from the edge, passes what is done, and opens towards what is to do now. */
function Setup({ intent }: { intent: Intent }) {
  const store = useStore(), page = useRef<HTMLDivElement>(null), [chosen, setChosen] = useState<number | null>(null), steps = useSteps(intent, setChosen);
  const next = steps.findIndex(item => !item.done), open = chosen ?? (next < 0 ? steps.length - 1 : next), ready = { agent: Boolean(store.key && store.wallet), give: Boolean(store.brief), self: Boolean(store.wallet), review: true }[intent];
  const boxes = useBoxes(page, ["head", "first", "open", "title", "body"], `${intent}${open}${store.key}${store.wallet}${store.brief}`), first = boxes?.first, now = boxes?.open, body = boxes?.body, wide = window.innerWidth >= 1000;
  useScene(() => first && now ? stepped({ x: first.x + first.width / 2, enter: boxes!.head!.y + 34, top: first.y - 34, at: now.y + now.height / 2, until: boxes!.title!.x + boxes!.title!.width, body: wide && body ? body : null }) : null, first && now ? JSON.stringify(boxes) : "", { ms: 700 });
  return (
    <div ref={page} className="setup">
      <div className="setup-head" data-box="head"><h1 tabIndex={-1}>{INTENTS[intent].head}</h1><p>{INTENTS[intent].say}</p></div>
      <ol className="steps">{steps.map((item, index) => (
        <li key={item.name} data-open={open === index || undefined} data-done={item.done ? true : undefined}>
          <button type="button" aria-expanded={open === index} onClick={() => setChosen(index)}><i aria-hidden="true" data-box={index === open ? "open" : index === 0 ? "first" : undefined} /><strong data-box={index === open ? "title" : undefined}>{item.title}</strong>{item.done && <span>{item.done}</span>}</button>
          {index === 0 && open === 0 && <i className="step-first" data-box="first" aria-hidden="true" />}
        </li>
      ))}</ol>
      <section key={open} className="step-body" data-box="body" aria-label={steps[open].title}><h2>{steps[open].asks}</h2>{steps[open].body}</section>
      <div className="setup-go"><Button look={ready ? "main" : "quiet"} onClick={() => go(intent === "give" && store.brief ? "/agreements/new" : intent === "give" || intent === "review" ? "/workspace" : "/explore", "enter")}>{!ready ? "Finish this later" : intent === "give" ? "Go on with the draft" : intent === "review" ? "Go to my workspace" : "See open work"}</Button></div>
    </div>
  );
}

export function Onboarding() {
  const { parts } = useRoute(), intent = (parts[1] in INTENTS ? parts[1] : null) as Intent | null;
  return (
    <main className="entry onboard" id="main" data-step={intent ? "setup" : "choose"}>
      <header className="entry-bar"><Brand to="/workspace" /><p>{intent ? <Link to="/onboarding" move="none">Choose again</Link> : <Link to="/explore" move="enter">Look around first</Link>}</p></header>
      {intent ? <Setup key={intent} intent={intent} /> : <Choose />}
    </main>
  );
}

function Choose() {
  const store = useStore(), page = useRef<HTMLDivElement>(null), [near, setNear] = useState<Intent>(store.intent ?? "give"), [print, setPrint] = useState(""), boxes = useBoxes(page, ["way"], ""), box = boxes?.way ?? null;
  useEffect(() => { void fingerprint("you@example.test").then(setPrint); }, []);
  useScene(() => box && print ? way(near, box, print).scene() : null, box && print ? `${near}${JSON.stringify(box)}` : "", { ms: 760 });
  return (
    <div ref={page} className="choose">
      <div className="choose-text"><h1 tabIndex={-1}>What brings you here?</h1>
        <ul className="intents">{ORDER.map(id => (
          <li key={id} data-near={near === id || undefined}><a href={`/onboarding/${id}`} onMouseEnter={() => setNear(id)} onFocus={() => setNear(id)} onClick={event => { event.preventDefault(); set({ intent: id }); go(`/onboarding/${id}`, "none"); }}><strong>{INTENTS[id].choice}</strong><span>{INTENTS[id].more}</span></a></li>
        ))}</ul>
        <p className="small">You can do the others later, with the same account.</p></div>
      <div className="way-box"><div data-box="way" />{box && print && <Way key={near} intent={near} box={box} print={print} />}</div>
    </div>
  );
}
