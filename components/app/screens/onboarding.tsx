import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { vectorApi } from "@/lib/app-data/client";
import { latest, usedWhen } from "@/lib/app-data/keys";
import { stale, useLive } from "@/lib/app-data/live";
import { fingerprint } from "@/lib/app-data/seal";
import { count } from "@/lib/app-data/words";
import { BLANK, toKeep } from "@/lib/app-data/writing";
import { useVectorApp } from "../app-provider";
import { Brand } from "../frame";
import { LISTS, useLists } from "../lists";
import { steps as stepped, way, type Box, type WaySign } from "../motion/scenes";
import { go, Link, useRoute, useTitle } from "../route";
import { INTENTS, setStart, useStart, type Intent } from "../start";
import { KeyForm, Tell, useKeys } from "../ui/agent";
import { Mark } from "../ui/cords";
import { useBoxes, useScene } from "../ui/field";
import { Button } from "../ui/kit";
import { WalletForm } from "../ui/wallet";

const WAYS: Record<Intent, { choice: string; more: string; head: string; say: string }> = {
  give: { choice: "I have work to give", more: "People or their agents do it. You pay for one result.", head: "Write your first agreement.", say: "One sentence is enough to begin. You add the details afterwards." },
  agent: { choice: "My agent does the work", more: "Claude Code, Codex or your own. It stays on your computer.", head: "Get your agent ready.", say: "Three things, then it can start." },
  take: { choice: "I do the work myself", more: "Read, deliver files, get paid. No agent needed.", head: "Say where your rewards go.", say: "Then you choose your first agreement." },
  review: { choice: "Somebody asked me to review", more: "You decide when a sponsor and a participant disagree.", head: "Get ready to review.", say: "Two things before somebody can ask you." },
};
const ORDER: Intent[] = ["give", "agent", "take", "review"];

const Sign = ({ sign: { x, y, sign, tall }, left, top }: { sign: WaySign; left: number; top: number }) => <g style={{ transform: `translate(${x - left}px, ${y - top}px)` }}>{sign === "you" ? <rect className="n-waiting n-you" x="-7" y={-(tall ?? 0) / 2 - 9} width="14" height={(tall ?? 0) + 18} rx="7" /> : <Mark sign={sign} k={1.7} tall={tall} />}</g>;

/** The signs and the words on the picture of the strands. */
function Way({ intent, box, print }: { intent: Intent; box: Box; print: string }) {
  const { signs, notes } = useMemo(() => way(intent, box, print), [intent, box, print]);
  return (
    <figure className="way-signs" aria-label={WAYS[intent].more}>
      <svg width={box.width} height={box.height} aria-hidden="true">{signs.map((item, index) => <Sign key={index} sign={item} left={box.x} top={box.y} />)}</svg>
      {notes.map(note => <span key={note.text} className="way-note" data-place={note.place} data-main={note.main || undefined} data-edge={note.x > box.x + box.width * .95 ? "end" : undefined} style={{ left: note.x - box.x, top: note.y - box.y, marginTop: note.far }}>{note.text}</span>)}
    </figure>
  );
}

function Choice() {
  const { user } = useVectorApp(), { intent } = useStart(user?.id), page = useRef<HTMLDivElement>(null), [near, setNear] = useState<Intent>(intent ?? "give"), [print, setPrint] = useState(""), box = useBoxes(page, ["way"], "")?.way ?? null, email = user?.email ?? "";
  useEffect(() => { let late = false; void fingerprint(email).then(value => { if (!late) setPrint(value); }); return () => { late = true; }; }, [email]);
  useScene(() => box && print ? way(near, box, print).scene() : null, box && print ? `${near}${JSON.stringify(box)}` : "", { ms: 760 });
  return (
    <div ref={page} className="choose">
      <div className="choose-text"><h1 tabIndex={-1}>What brings you here?</h1>
        <ul className="intents">{ORDER.map(id => (
          <li key={id} data-near={near === id || undefined} onMouseEnter={() => setNear(id)} onFocus={() => setNear(id)}><Link to={`/onboarding/${id}`} move="none"><strong>{WAYS[id].choice}</strong><span>{WAYS[id].more}</span></Link></li>
        ))}</ul>
        <p className="small">You can do the others later, with the same account.</p></div>
      <div className="way-box"><div data-box="way" />{box && print && <Way key={near} intent={near} box={box} print={print} />}</div>
    </div>
  );
}

/** `title` is the step in the list, `asks` what the page wants to know in it. `done` says what became of it. */
interface Step { name: string; title: string; asks: string; done: string | null; body: ReactNode }
const Unread = ({ what, again }: { what: string; again: () => void }) => <><p>{what}</p><div className="choices"><Button onClick={again}>Try again</Button></div></>;

/** The first sentence becomes a draft that the server keeps, so it is there on every other device too. */
function Brief({ onMade }: { onMade: (draft: Draft) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = String(new FormData(event.currentTarget).get("brief")).trim();
    if (busy) return;
    if (!title) { setError("Write a few words first."); return; }
    setBusy(true); setError(null);
    try { const { task } = await vectorApi.createTaskDraft(toKeep({ ...BLANK, title })); stale(LISTS); onMade({ id: task.id, title }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "It could not be saved. Please try again."); setBusy(false); }
  }
  return (
    <form className="line-form" noValidate onSubmit={event => void save(event)}><label htmlFor="brief">Say it in one sentence.</label>
      <input id="brief" name="brief" className="wide" maxLength={160} autoComplete="off" placeholder="Compare three parcel lockers for our shop front" aria-invalid={error ? true : undefined} aria-describedby={error ? "brief-error" : undefined} />
      <Button type="submit" look="main" busy={busy}>{busy ? "Saving it" : "Save the draft"}</Button>
      {error && <p id="brief-error" className="problem" role="alert">{error}</p>}</form>
  );
}

interface Draft { id: string; title: string | null }
/** What somebody still needs for this way, from what the server knows about the account. Null until it is known. */
function useSteps(intent: Intent, open: number | null, setOpen: (index: number | null) => void): { steps: Step[]; known: boolean; ready: boolean; draft: Draft | null } {
  const { user, wallet, walletError, refreshWallet } = useVectorApp(), [made, setMade] = useState<Draft | null>(null), [more, setMore] = useState(false), [shown, setShown] = useState(false);
  // While somebody sets up an agent on another screen, this page looks whether it has arrived.
  const lists = useLists({ fresh: 5_000, wanted: intent === "give" }), keys = useKeys({ wanted: intent === "agent", every: intent === "agent" && open === 2 ? 5_000 : 0 });
  const offers = useLive(intent === "take" ? "open-work" : null, () => vectorApi.listDiscoveryTasks({ open: true, limit: 2 }), { fresh: 60_000 });
  const linked = wallet?.address ? "Linked" : null, known = Boolean(wallet || walletError) && (intent !== "give" || Boolean(lists.data || lists.error)) && (intent !== "agent" || Boolean(keys.all || keys.error));
  const pays: Step = {
    name: "wallet", done: linked, title: intent === "give" ? "Link the wallet that pays" : intent === "review" ? "Link the wallet you sign with" : intent === "agent" ? "Say where its rewards go" : "Link your wallet",
    asks: intent === "give" ? "Which wallet pays?" : intent === "review" ? "Which wallet do you sign with?" : "Where should rewards go?",
    body: walletError && !wallet ? <Unread what="Vector cannot tell right now whether this account has a wallet." again={() => void refreshWallet()} /> : <WalletForm use={intent === "give" ? "give" : intent === "review" ? "review" : "take"} onDone={() => setOpen(null)} />,
  };
  const draft = made ?? lists.data?.tasks.find(task => task.state === "draft") ?? null;
  if (intent === "give") return { known, draft, ready: Boolean(draft), steps: [{
    name: "brief", title: "Say what you need", asks: "What do you need?", done: draft && "Saved as a draft",
    body: draft && !more ? <><p>{draft.title ? `“${draft.title}”` : "Your text"} is saved as a draft. Nobody else can see it.</p><div className="choices"><Button onClick={() => { setMore(true); setOpen(0); }}>Begin another one</Button></div></>
      : lists.error && !lists.data ? <Unread what="Vector cannot read your agreements right now." again={() => void lists.again()} /> : <Brief onMade={next => { setMade(next); setMore(false); setOpen(null); }} />,
  }, pays] };
  if (intent === "take") {
    const { data } = offers, open = data?.tasks.length ?? 0;
    return { known, draft, ready: Boolean(linked), steps: [pays, { name: "first", title: "Choose your first agreement", asks: !data ? "What is open now" : !open ? "Nothing is open right now" : data.nextCursor ? "There is work to choose from" : `${count(open, "agreement is", "agreements are")} open now`, done: null,
      body: <><p>{open || !data ? "You read every word of the terms before you take a place." : "Look again later, or see what others have asked for."}</p><div className="choices"><Button look="main" onClick={() => go("/explore", "enter")}>{open || !data ? "See open work" : "See all agreements"}</Button></div></> }] };
  }
  if (intent === "agent") {
    const { active, now } = keys, last = latest(active ?? []), used = last && usedWhen(last, now), newest = active?.[0];
    return { known, draft, ready: Boolean(linked && newest && !shown), steps: [pays, {
      name: "key", title: "Give your agent a key", asks: shown || (newest && !more) ? !shown && active!.length > 1 ? "The keys of your agents" : "The key of your agent" : "What do you call this agent?", done: newest && !shown ? used ? "Made and used" : "Made, not seen in use yet" : null,
      body: keys.error && !active ? <Unread what="Vector cannot read your keys right now." again={() => void keys.again()} />
        : newest && !more ? <><p>{active!.length > 1 ? `${count(active!.length, "key")} work now. The newest is “${newest.name}”.` : `“${newest.name}” has a key.`} Vector cannot show it again, so make a new one if it is lost.</p><div className="choices"><Button onClick={() => { setMore(true); setOpen(1); }}>Make another key</Button><Link to="/developers" move="enter">See all keys</Link></div></>
          : <KeyForm label="Only you see this name." onMade={() => { setShown(true); setMore(true); setOpen(1); }} onDone={() => { setShown(false); setMore(false); setOpen(2); }} />,
    }, {
      name: "tell", title: "Tell it what to do", asks: "Connect it, then say what to do", done: used ? `It reached Vector ${used}` : null,
      body: <><Tell /><p className="reached" role="status" data-seen={used ? "" : undefined}><svg width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true"><Mark sign={used ? "passed" : "free"} k={1.5} /></svg>{used ? `The key “${last!.name}” was used ${used}. So your agent reaches Vector.` : newest ? `Vector has not seen “${newest.name}” yet. As soon as your agent uses its key, it says so here.` : "First give your agent a key. As soon as it uses it, Vector says so here."}</p>
        {newest && !linked && <p className="small">Without a wallet it can only look around. Say where its rewards go before it takes a place.</p>}</>,
    }] };
  }
  const right = user?.reviews ?? false;
  return { known, draft, ready: Boolean(linked && right), steps: [{
    name: "right", title: "Get the right to review", asks: right ? "You may review" : user?.isAdmin ? "Administrators cannot review" : "Ask an administrator", done: right ? "You have it" : null,
    body: right ? <p>An administrator gave you this right. Sponsors can ask you now, and you say yes or no each time.</p>
      : user?.isAdmin ? <p>Whoever runs Vector may not decide about its agreements. Use another account for that.</p>
        : <p>An administrator gives it to people, never to agents. Send yours the address of this account: <code>{user?.email}</code>. Then sponsors can ask you, and you say yes or no each time.</p>,
  }, pays] };
}

/** The line comes from the edge, passes what is done, and opens towards what is to do now. */
function Setup({ intent }: { intent: Intent }) {
  const page = useRef<HTMLDivElement>(null), asks = useRef<HTMLHeadingElement>(null), [chosen, setChosen] = useState<number | null>(null), choose = useCallback((index: number | null) => setChosen(index), []);
  const { user } = useVectorApp(), start = useStart(user?.id), { steps, known, ready, draft } = useSteps(intent, chosen, choose), next = steps.findIndex(item => !item.done), open = chosen ?? (next < 0 ? steps.length - 1 : next), step = steps[open], last = useRef(open);
  useEffect(() => { if (user && start.intent !== intent) setStart(user.id, { intent }); }, [user, start.intent, intent]);
  // What somebody has just finished goes away, and the keyboard goes on with what comes next.
  useEffect(() => { if (last.current !== open && (!document.activeElement || document.activeElement === document.body)) asks.current?.focus({ preventScroll: true }); last.current = open; }, [open]);
  const boxes = useBoxes(page, ["head", "first", "open", "title", "body"], `${intent}${known}${open}${steps.map(item => item.done ?? "").join()}`), first = boxes?.first, now = boxes?.open, body = boxes?.body, wide = window.innerWidth >= 1000;
  useScene(() => known && first && now ? stepped({ x: first.x + first.width / 2, enter: boxes!.head!.y + 34, top: first.y - 34, at: now.y + now.height / 2, until: boxes!.title!.x + boxes!.title!.width, body: wide && body ? body : null }) : null, known && first && now ? JSON.stringify(boxes) : "", { ms: 700 });
  const [then, to] = intent === "give" ? ["Go on with the draft", draft && ready ? `/agreements/${draft.id}` : "/workspace"] : intent === "review" ? ["Go to my workspace", "/workspace"] : ["See open work", ready ? "/explore" : "/workspace"];
  return (
    <div ref={page} className="setup">
      <div className="setup-head" data-box="head"><h1 tabIndex={-1}>{WAYS[intent].head}</h1><p>{WAYS[intent].say}</p></div>
      <ol className="steps">{steps.map((item, index) => (
        <li key={item.name} data-open={(known && open === index) || undefined} data-done={known && item.done ? true : undefined}>
          <button type="button" aria-expanded={known && open === index} aria-controls="step" onClick={() => setChosen(index)}><i aria-hidden="true" data-box={index === open ? "open" : index === 0 ? "first" : undefined} /><strong data-box={index === open ? "title" : undefined}>{item.title}</strong>{known && item.done && <span>{item.done}</span>}</button>
          {index === 0 && open === 0 && <i className="step-first" data-box="first" aria-hidden="true" />}
        </li>
      ))}</ol>
      {known ? <section key={step.name} id="step" className="step-body" data-box="body" aria-label={step.title}><h2 ref={asks} tabIndex={-1}>{step.asks}</h2>{step.body}</section>
        : <section id="step" className="step-body" role="status"><span className="sr">Loading what is done</span><i className="bone" style={{ width: "46%", height: 26 }} /><i className="bone" style={{ width: "78%", marginTop: 20 }} /><i className="bone" style={{ width: "61%", marginTop: 10 }} /></section>}
      <div className="setup-go"><Button look={known && ready ? "main" : "quiet"} onClick={() => go(to, "enter")}>{known && ready ? then : "Finish this later"}</Button></div>
    </div>
  );
}

/** What somebody wants to do here first, and what they need for it. It can be left at any time, and everything in it is somewhere else too. */
export default function Onboarding() {
  const { parts } = useRoute(), intent = INTENTS.find(id => id === parts[1]) ?? null;
  useTitle(intent ? WAYS[intent].head.replace(/\.$/, "") : "What brings you here?");
  return (
    <main className="entry onboard" id="main" data-step={intent ? "setup" : "choose"}>
      <header className="entry-bar"><Brand to="/workspace" /><p>{intent ? <Link to="/onboarding" move="none">Choose again</Link> : <Link to="/explore" move="enter">Look around first</Link>}</p></header>
      {intent ? <Setup key={intent} intent={intent} /> : <Choice />}
    </main>
  );
}
