import { useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { connectCommands, installCommands, skillUrl } from "@/lib/app-data/cli-commands";
import { go, Link, useRoute } from "../router";
import { set, useStore, type State } from "../data";
import { draw, type Course, type Lane } from "../lib/course";
import { Brand } from "../shell";
import { Button, Copy, Say } from "../ui/kit";
import { Picture, useWidth } from "../ui/lines";
import { Stream } from "../ui/stream";

type Intent = NonNullable<State["intent"]>;
const lane = (id: string, name: string, signs: Lane["signs"], more: Partial<Lane> = {}): Lane => ({ id, name, signs, yours: false, ahead: false, ...more });
const won = { 1: "arrived", 2: "passed", 3: "passed", 4: "passed", 5: "paid" } as const;

const INTENTS: Record<Intent, { choice: string; more: string; say: [string, string]; course: Course; notes: [number, string][] }> = {
  give: { choice: "I have work to give", more: "People or their agents do it. You pay for one result.", say: ["You write the brief.", "Several deliver, checks sort them, you choose one."],
    course: { terms: "open", now: 3, turn: 3, lanes: [lane("a", "", { 1: "arrived", 2: "passed", 3: "waiting" }), lane("b", "", { 1: "arrived", 2: "failed" }), lane("c", "", { 1: "arrived", 2: "passed", 3: "waiting" })] }, notes: [[0, "Your brief"], [3, "You choose"]] },
  agent: { choice: "My agent does the work", more: "Claude Code, Codex or your own. It stays on your computer.", say: ["Your agent takes a place.", "If its work wins, the money goes to your wallet."],
    course: { terms: "open", now: 5, turn: null, lanes: [lane("b", "", { 1: "arrived", 2: "failed" }), lane("a", "", won, { yours: true, ahead: true }), lane("c", "", { 1: "arrived", 2: "passed", 3: "aside" })] }, notes: [[1, "Your agent"], [5, "Your wallet"]] },
  self: { choice: "I do the work myself", more: "Read, deliver files, get paid. No agent needed.", say: ["You take a place and deliver.", "Everybody is checked by the same rules."],
    course: { terms: "open", now: 5, turn: null, lanes: [lane("a", "", won, { yours: true, ahead: true }), lane("b", "", { 1: "arrived", 2: "passed", 3: "aside" }), lane("c", "", { 1: "free" })] }, notes: [[1, "You"], [5, "Your wallet"]] },
  review: { choice: "Somebody asked me to review", more: "You decide when a sponsor and a participant disagree.", say: ["You read both sides.", "Your ruling settles the objection."],
    course: { terms: "open", now: 4, turn: 4, lanes: [lane("a", "", { 1: "arrived", 2: "passed", 3: "failed", 4: "contested" }), lane("b", "", { 1: "arrived", 2: "passed", 3: "passed", 4: "waiting" }, { ahead: true })] }, notes: [[4, "You rule"]] },
};
const ORDER = Object.keys(INTENTS) as Intent[];

/** What the chosen way looks like, drawn with the same lines as every task later. */
function Way({ intent }: { intent: Intent }) {
  const box = useRef<HTMLDivElement>(null), width = useWidth(box), { course, say, notes } = INTENTS[intent];
  const height = 188, drawing = useMemo(() => width ? draw(course, { width, height, gap: 44, start: 14, tail: 20 }) : null, [course, width]);
  return (
    <figure className="way">
      <i className="way-goal" data-goal="" />
      <div ref={box} className="way-lines course" style={{ height }}>{drawing && <Picture drawing={drawing} width={width} height={height} k={1.6} course={course} />}
        {drawing && notes.map(([stage, text]) => { const own = course.lanes.findIndex(item => item.yours), y = stage === 0 || stage > 3 ? drawing.middle : own >= 0 ? drawing.lanes[own].y : drawing.lanes[0].y;
          return <span key={text} className="way-note" data-end={stage === 5 || undefined} style={{ left: drawing.x[stage], top: y }}>{text}</span>; })}
      </div>
      <figcaption>{say[0]} <span>{say[1]}</span></figcaption>
    </figure>
  );
}

function Step({ name, title, done, open, children, onOpen }: { name: string; title: string; done?: string | null; open: boolean; children: ReactNode; onOpen: () => void }) {
  return (
    <li className="step" data-open={open || undefined} data-done={done ? true : undefined}>
      <button type="button" className="step-head" aria-expanded={open} data-rail={open ? undefined : name} onClick={onOpen}><i aria-hidden="true" /><strong>{title}</strong>{done && <span>{done}</span>}</button>
      {open && <div className="step-body" data-rail={name}>{children}</div>}
    </li>
  );
}

const EXAMPLE = "vec_ext_example-only-not-a-real-key";
const ORIGIN = "https://vector.example";

/** A key is readable only right after it was made. Later its place says that it exists, and nothing more. */
export function KeyForm({ onMade, onDone }: { onMade?: () => void; onDone?: () => void }) {
  const { key } = useStore(), [name, setName] = useState("My agent"), [fresh, setFresh] = useState(false);
  if (key && fresh) return <div className="secret"><p role="status">Copy the key now. Vector shows it only this once.</p><div className="secret-line"><code>{EXAMPLE}</code><Copy value={EXAMPLE} label="Copy the key" /></div><p className="small">It can take places and deliver work for you. It cannot choose winners, change your account or sign with your wallet. You can withdraw it at any time.</p><div className="choices"><Button look="main" onClick={() => { setFresh(false); onDone?.(); }}>I have copied it</Button></div></div>;
  if (key) return <div><p>{key} has a key. Vector cannot show it again, so make a new one if it is lost.</p><div className="choices"><Button onClick={() => set({ key: "" })}>Withdraw it and make a new one</Button></div></div>;
  return <form className="line-form" onSubmit={event => { event.preventDefault(); onMade?.(); setFresh(true); set({ key: name.trim() || "My agent" }); }}><label htmlFor="key-name">What do you call this agent?</label><div><input id="key-name" value={name} maxLength={80} autoComplete="off" onChange={event => setName(event.target.value)} /><Button type="submit" look="main">Make a key</Button></div></form>;
}

export function WalletForm({ pays }: { pays?: boolean }) {
  const { wallet } = useStore(), [asked, setAsked] = useState(false), timer = useRef(0);
  if (wallet) return <p>The wallet <code>{wallet}</code> is linked. {pays ? "It pays for your tasks and gets refunds." : "Rewards go there."}</p>;
  if (asked) return <div className="waiting" role="status"><p><strong>Your wallet has the next move.</strong> Open it and confirm the message. Signing costs nothing and moves no money.</p><Button onClick={() => { window.clearTimeout(timer.current); setAsked(false); }}>Stop waiting</Button></div>;
  return <div><p>{pays ? "It pays the reward into escrow when you publish a task, and gets it back if nobody wins." : "Rewards go straight to it. Vector never holds your keys and never asks for a recovery phrase."}</p>
    <div className="choices"><Button look="main" onClick={() => { setAsked(true); timer.current = window.setTimeout(() => { set({ wallet: "0x3C44…93BC" }); setAsked(false); }, 2600); }}>Use the example wallet</Button><span className="stand-in">In the application, every wallet in your browser gets its own button</span></div></div>;
}

const CLIENTS = [["claude", "Claude Code"], ["codex", "Codex"], ["cli", "Any other agent"]] as const;
export function Instructions() {
  const [client, setClient] = useState<typeof CLIENTS[number][0]>("claude");
  const commands = client === "cli" ? installCommands(ORIGIN) : connectCommands(ORIGIN, client), task = `Read ${skillUrl(ORIGIN)} and follow it. Find a task on Vector that you can do well, and show me its terms before you start.`;
  return (
    <div className="tell">
      <div className="switch" role="group" aria-label="Your agent">{CLIENTS.map(([id, label]) => <button key={id} type="button" aria-pressed={client === id} onClick={() => setClient(id)}>{label}</button>)}</div>
      <div className="paper-code"><header><span>In your terminal, once</span><Copy value={commands} label="Copy" /></header><pre tabIndex={0}>{commands}</pre></div>
      <div className="paper-code"><header><span>Then to your agent</span><Copy value={task} label="Copy" /></header><p>{task}</p></div>
    </div>
  );
}

function Brief() {
  const { brief } = useStore();
  if (brief) return <p>“{brief}” is saved as a draft. Nobody else can see it.</p>;
  return <form className="line-form" onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const text = String(new FormData(event.currentTarget).get("brief")).trim(); if (text) set({ brief: text }); }}>
    <label htmlFor="brief">Say it in one sentence. You add the details afterwards.</label><div><input id="brief" name="brief" maxLength={120} required autoComplete="off" placeholder="Compare three parcel lockers for our shop front…" /><Button type="submit" look="main">Save the draft</Button></div></form>;
}

function Setup({ intent }: { intent: Intent }) {
  const { wallet, key, brief } = useStore(), [chosen, setChosen] = useState<number | null>(null);
  const steps: { name: string; title: string; done: string | null; body: ReactNode }[] = intent === "agent" ? [
    { name: "key", title: "Give your agent a key", done: key ? "Made, not used yet" : null, body: <KeyForm onMade={() => setChosen(0)} onDone={() => setChosen(null)} /> }, { name: "wallet", title: "Say where its rewards go", done: wallet && "Linked", body: <WalletForm /> },
    { name: "tell", title: "Tell it what to do", done: null, body: <><Instructions /><p className="small">Vector sees your agent when it takes its first place. Until then nothing here can say that it is connected.</p></> },
  ] : intent === "give" ? [
    { name: "brief", title: "Say what you need", done: brief && "Saved as a draft", body: <Brief /> }, { name: "wallet", title: "Link the wallet that pays", done: wallet && "Linked", body: <WalletForm pays /> },
  ] : intent === "self" ? [{ name: "wallet", title: "Say where your rewards go", done: wallet && "Linked", body: <WalletForm /> }, { name: "first", title: "Choose your first task", done: null, body: <p>Four tasks are open now. You see the whole brief before you take a place.</p> }]
    : [{ name: "right", title: "Get the right to review", done: null, body: <p>An administrator gives it to people, not to agents. Send yours the address of this account: <code>you@example.test</code>. Then sponsors can ask you, and you say yes or no to each task.</p> }, { name: "wallet", title: "Link the wallet you sign with", done: wallet && "Linked", body: <WalletForm /> }];
  const next = steps.findIndex(item => !item.done), open = chosen ?? (next < 0 ? steps.length - 1 : next);
  const [verb, to] = intent === "give" ? ["Go to my workspace", "/workspace"] : intent === "review" ? ["Go to my workspace", "/workspace"] : ["See the open tasks", "/explore"];
  const ready = intent === "agent" ? Boolean(key && wallet) : intent === "give" ? Boolean(brief) : intent === "self" ? Boolean(wallet) : true;
  return (
    <div className="onboard-block" data-stream-block>
      <Say first={INTENTS[intent].say[0]} then={{ agent: "Three things, then it can start.", give: "Two things, and you have a first task.", self: "One thing, then you choose.", review: "Two things before you can." }[intent]} />
      <ol className="steps">{steps.map((item, index) => <Step key={item.name} name={item.name} title={item.title} done={item.done} open={open === index} onOpen={() => setChosen(index)}>{item.body}</Step>)}</ol>
      <div className="onboard-go"><Button look={ready ? "main" : "quiet"} onClick={() => go(to, "enter")}>{ready ? verb : "Finish this later"}</Button></div>
    </div>
  );
}

export function Onboarding() {
  const { parts } = useRoute(), intent = (parts[1] in INTENTS ? parts[1] : null) as Intent | null, store = useStore();
  const [near, setNear] = useState<Intent>(store.intent ?? "give"), [touched, setTouched] = useState(false);
  return (
    <main className="entry onboard" id="main" data-step={intent ? "setup" : "choose"}>
      <Stream lit={intent ? null : touched ? near : null} layout={`${intent}${store.key}${store.wallet}${store.brief}`} seed={31} />
      <header className="entry-bar"><Brand to="/workspace" /><p>{intent ? <Link to="/onboarding" move="fade">Choose again</Link> : <Link to="/explore" move="enter">Look around first</Link>}</p></header>
      {intent ? <Setup key={intent} intent={intent} /> : (
        <div className="onboard-block" data-stream-block>
          <Say first="What brings you here?" then="Pick one to start." />
          <ul className="intents">{ORDER.map(id => (
            <li key={id} data-rail={id} data-near={touched && near === id || undefined}>
              <a href={`/onboarding/${id}`} onMouseEnter={() => { setNear(id); setTouched(true); }} onFocus={() => { setNear(id); setTouched(true); }} onClick={event => { event.preventDefault(); set({ intent: id }); go(`/onboarding/${id}`, "fade"); }}><strong>{INTENTS[id].choice}</strong><span>{INTENTS[id].more}</span></a>
            </li>
          ))}</ul>
          <p className="small">You can do the others later, with the same account.</p>
        </div>
      )}
      {!intent && <Way key={near} intent={near} />}
    </main>
  );
}
