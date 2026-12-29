import { useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from "react";
import { set, usePerson, useStore } from "../data";
import { courseOf, type StageKey } from "../lib/course";
import { count, date, lower, shortDate } from "../lib/say";
import { fingerprint } from "../lib/seal";
import { asTerms, BEGINNINGS, BLANK, CHECKS, gaps, plain, rewardOf, type Check, type Need, type Writing } from "../lib/writing";
import { go, Link } from "../router";
import { Button, Copy, Frozen, Pick } from "../ui/kit";
import { CourseMap } from "../ui/map";
import { Seal } from "../ui/seal";
import { WalletForm } from "./wallet";

/** A field that is as high as its text, in every browser. */
function Grow({ label, value, className = "", placeholder, onText, ...rest }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange"> & { label: string; value: string; onText: (value: string) => void }) {
  if (useContext(Frozen)) return <span className={`still ${className}`}>{value}</span>;
  return <span className={`grow ${className}`} data-text={`${value || placeholder} `} data-blank={!value || undefined}><textarea rows={1} aria-label={label} value={value} placeholder={placeholder} onChange={event => onText(event.target.value.replace(/\n{3,}/g, "\n\n"))} {...rest} /></span>;
}
function Word({ label, value, id, wide = 3, mono, placeholder, onText }: { label: string; value: string; id?: string; wide?: number; mono?: boolean; placeholder?: string; onText: (value: string) => void }) {
  if (useContext(Frozen)) return mono ? <code>{value}</code> : <>{value}</>;
  return <input id={id} className="word" data-mono={mono || undefined} aria-label={label} value={value} placeholder={placeholder} inputMode={wide < 6 ? "decimal" : undefined} autoComplete="off" spellCheck={false} style={{ width: `calc(${Math.max(wide, value.length + (mono ? 1 : .4))}ch + 4px)` }} onChange={event => onText(wide < 6 ? event.target.value.replace(/[^\d.]/g, "") : event.target.value)} />;
}
/** A day as part of the sentence. While it is chosen, the browser's own field takes its place. */
function Day({ id, label, value, onText }: { id: string; label: string; value: string; onText: (value: string) => void }) {
  const text = value ? new Date(`${value}T12:00:00`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "choose the last day";
  if (useContext(Frozen)) return <>{text}</>;
  return <span className="pick day"><span aria-hidden="true">{text}</span><input id={id} type="date" aria-label={label} min="2026-12-31" value={value} onClick={event => { try { event.currentTarget.showPicker(); } catch { /* The field itself is still there. */ } }} onChange={event => onText(event.target.value)} /></span>;
}
/** A file from this computer. Only its name and size are read here. */
function FromDisk({ id, children, many, onFiles }: { id?: string; children: ReactNode; many?: boolean; onFiles: (files: File[]) => void }) {
  if (useContext(Frozen)) return null;
  return <label className="from-disk"><input id={id} type="file" multiple={many} onChange={event => { onFiles([...event.target.files ?? []]); event.target.value = ""; }} /><span>{children}</span></label>;
}

const WAYS = { open: "Everybody can take a place", one: "One person or agent takes it", offers: "I choose from offers" } as const, WINS = { choice: "the one that I like best", first: "the first one", best: "the best result" } as const, SEEN = { all: "everybody sees it", them: "only participants see it", none: "nobody sees it, Vector checks with it" } as const;
const DAYS = { 1: "1 day", 2: "2 days", 3: "3 days", 5: "5 days", 7: "7 days", 14: "14 days" } as const, AGAIN = { 1: "cannot replace their delivery", 2: "can replace it once", 3: "can replace it twice", 5: "can replace it four times" } as const, PLACES = { 1: "one place", 2: "two places", 3: "three places", 5: "five places", 10: "ten places" } as const;
const REVIEWERS = { "": "choose somebody", "reviewer@example.test": "reviewer@example.test", "reviewer-2@example.test": "reviewer-2@example.test", "reviewer-3@example.test": "reviewer-3@example.test" };
const FIELD: Record<StageKey, string> = { terms: "w-title", work: "w-deliver", checks: "w-needs", decision: "w-wins", objections: "w-reviewer-1", payout: "w-pays" };

/** The sponsor writes on the paper that everybody signs up to later. The drawing above grows with every decision. */
export function Draft({ id, title, objective }: { id: string; title: string; objective: string }) {
  const store = useStore(), person = usePerson(), key = id === "new" ? "local" : id, now: Writing = useMemo(() => store.papers[key] ?? { ...BLANK, title, why: objective }, [store.papers, key, title, objective]);
  const [stage, setStage] = useState<StageKey>("terms"), [live, setLive] = useState(""), [tying, setTying] = useState(false), [paying, setPaying] = useState(false), [says, setSays] = useState(""), [asked, setAsked] = useState(false), map = useRef<HTMLDivElement>(null), form = useRef<HTMLFormElement>(null), side = useRef<HTMLHeadingElement>(null);
  const change = (part: Partial<Writing>) => set(from => { const next = { ...(from.papers[key] ?? now), ...part }; return { papers: { ...from.papers, [key]: next }, ...(key === "local" ? { brief: next.title || null } : {}) }; });
  const text = plain(now), missing = gaps(now), fixed = Boolean(now.fixed), print = now.fixed || live, untouched = !now.title && !now.why && !now.needs.length && !now.deliver;
  // Every letter ties another knot. It only closes when the text is fixed.
  useEffect(() => { let old = false; void fingerprint(text).then(value => { if (!old) setLive(value); }); return () => { old = true; }; }, [text]);
  const course = useMemo(() => courseOf({ terms: asTerms(now), phase: now.paid ? "open" : "awaiting-funding" }), [now]);
  const goTo = (field: string) => { const at = document.getElementById(field); (at?.closest("section, .grow") ?? at)?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); at?.focus({ preventScroll: true }); };
  const machine = now.needs.filter(item => item.text.trim() && item.by !== "me").length;
  const notes = [fixed ? "fixed" : "being written", now.until ? `until ${shortDate(now.until)}` : "no last day yet", machine ? `${machine} automatic` : "none automatic", now.wins === "choice" ? `within ${DAYS[now.decide as 7]}` : "by the checks", DAYS[now.object as 3], Number(now.pays) > 0 ? now.paid ? "in escrow" : "not paid in yet" : "no reward yet"];
  async function fix() {
    if (missing.length) { setAsked(true); setSays(`${count(missing.length, "thing is", "things are")} missing.`); goTo(missing[0].id); return; }
    setTying(true); setStage("terms"); change({ fixed: await fingerprint(text) }); setSays("The text is fixed."); window.scrollTo({ top: 0, behavior: "smooth" }); window.setTimeout(() => { setTying(false); side.current?.focus({ preventScroll: true }); }, 1300);
  }
  const setNeed = (which: number, part: Partial<Need>) => change({ needs: now.needs.map(item => item.id === which ? { ...item, ...part } : item) });
  const add = (value: string, after = now.needs.length - 1) => { const next = Math.max(0, ...now.needs.map(item => item.id)) + 1; change({ needs: now.needs.toSpliced(after + 1, 0, { id: next, text: value, by: "me", a: "", b: "" }) }); window.setTimeout(() => document.getElementById(`w-need-${next}`)?.focus(), 30); };
  const drop = (which: number) => { const at = now.needs.findIndex(item => item.id === which), next = now.needs[at - 1] ?? now.needs[at + 1]; change({ needs: now.needs.filter(item => item.id !== which) }); window.setTimeout(() => document.getElementById(next ? `w-need-${next.id}` : "w-need-new")?.focus(), 30); };
  const onNeed = (event: KeyboardEvent<HTMLTextAreaElement>, item: Need, index: number) => { if (event.key === "Enter") { event.preventDefault(); if (item.text.trim()) add("", index); } else if (event.key === "Backspace" && !item.text) { event.preventDefault(); drop(item.id); } };
  const wallet = person.account.wallet?.address ?? store.wallet;
  return (
    <>
      <header className="agreement-head"><Link className="back" to="/workspace" move="open" aria-label="Back to the workspace"><svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.500 4.500L7 10L12.500 15.500" /></svg></Link>
        <div><h1 tabIndex={-1}>{fixed ? now.title : "Write it as the others will read it."}</h1><p>{now.paid ? `Open until ${date(now.until)}.` : fixed ? "Fixed. It opens when both reviewers accept and the reward is in escrow." : untouched ? <>Begin with {Object.keys(BEGINNINGS).map((name, index, all) => <span key={name}>{index ? index === all.length - 1 ? " or " : ", " : ""}<button type="button" className="inline" onClick={() => { change(BEGINNINGS[name]); window.setTimeout(() => document.getElementById("w-title")?.focus(), 30); }}>{name}</button></span>)}, or just write.</> : "It saves itself on this page. Nobody else sees it before you fix it."}</p></div></header>
      <CourseMap box={map} id={key} course={course} print={print || null} loose={!fixed} tying={tying} stage={stage} notes={notes} reward={rewardOf(now)} funds={now.paid ? "in escrow" : "not paid in yet"} onStage={to => { setStage(to); goTo(FIELD[to]); }} entry={null} onEntry={() => {}} thread={null} />
      <p className="sr" role="status">{says}</p>
      <div className="panel" role="tabpanel" id="stage-panel" aria-labelledby={`tab-${stage}`}><div className="terms writing-page">
        <form ref={form} className="sheet contract writing" data-fixed={fixed || undefined} onSubmit={event => event.preventDefault()} onFocus={event => { const to = event.target.closest<HTMLElement>("[data-stage]")?.dataset.stage as StageKey | undefined; if (to && to !== stage) setStage(to); }}>
          <Frozen value={fixed}><fieldset><legend className="sr">The text of the agreement</legend>
            <div data-stage="terms">
              <div className="contract-seal" data-loose={!fixed || undefined} data-tying={tying || undefined}>{print && <Seal print={print} size={116} wires={fixed ? 5 : 1} />}</div>
              <h2><Grow id="w-title" label="Title" data-first={!now.title || undefined} value={now.title} maxLength={120} placeholder="What do you need?" onText={value => change({ title: value.replace(/\n/g, " ") })} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); document.getElementById("w-why")?.focus(); } }} /></h2>
              <Grow id="w-why" label="Why you need it" className="contract-why" value={now.why} maxLength={4000} placeholder="Why do you need it, and who will use it?" onText={value => change({ why: value })} />
              {!(fixed && !now.limits.trim()) && <section><h3>Limits</h3><Grow label="Limits" value={now.limits} maxLength={4000} placeholder="What must stay as it is? What may nobody do?" onText={value => change({ limits: value })} /></section>}
            </div>
            <section data-stage="work"><h3>The work</h3><div className="says">
              {!fixed && <div className="labelled"><label htmlFor="w-deliver">Deliver</label><Grow id="w-deliver" label="What to deliver" value={now.deliver} maxLength={300} placeholder="report.md, and prices.csv with one row for each offer" onText={value => change({ deliver: value.replace(/\n/g, " ") })} /></div>}
              <p>{fixed && `Deliver ${now.deliver} `}until <Day id="w-until" label="The last day" value={now.until} onText={until => change({ until })} />. They <Pick label="Replacing a delivery" value={now.again} options={AGAIN} onChange={again => change({ again })} />.</p>
              <p><Pick label="Who can do it" value={now.way} options={WAYS} onChange={way => change({ way })} />{now.way === "open" ? <>. There are <Pick label="Places" value={now.places} options={PLACES} onChange={places => change({ places })} />, and everybody works alone.</> : now.way === "one" ? <> and keeps it for <Pick label="How long one keeps it" value={now.hold} options={DAYS} onChange={hold => change({ hold })} />.</> : ". Nobody starts before that."}</p>
              {now.files.length > 0 && <ul className="files-in">{now.files.map((item, index) => <li key={item.name}><code>{item.name}</code><Pick label={`Who sees ${item.name}`} value={item.seen} options={SEEN} onChange={seen => change({ files: now.files.map((each, at) => at === index ? { ...each, seen } : each) })} />{!fixed && <button type="button" className="drop" aria-label={`Remove ${item.name}`} onClick={() => change({ files: now.files.filter((_, at) => at !== index) })}><Cross /></button>}</li>)}</ul>}
              {!fixed && <p><FromDisk many onFiles={files => change({ files: [...now.files, ...files.filter(file => !now.files.some(item => item.name === file.name)).map(file => ({ name: file.name, size: file.size, seen: "all" as const }))] })}>{now.files.length ? "Add more files" : "Add the files that they start from"}</FromDisk></p>}
            </div></section>
            <section data-stage="checks" id="w-needs" tabIndex={-1}><h3>What good work is</h3><div>
              <ol className="contract-needs">{now.needs.map((item, index) => <li key={item.id} data-person={item.by === "me" || undefined}>
                <Grow id={`w-need-${item.id}`} label={`Requirement ${index + 1}`} value={item.text} maxLength={500} placeholder="Something that a stranger could check" onText={value => setNeed(item.id, { text: value.replace(/\n/g, " ") })} onKeyDown={event => onNeed(event, item, index)} />
                <div className="by"><Pick label={`Who checks requirement ${index + 1}`} value={item.by} options={CHECKS} onChange={(by: Check) => setNeed(item.id, { by, a: by === "tests" ? "npm test" : "", b: "" })} /><Detail item={item} lower={now.lower} onLower={lower => change({ lower })} onChange={part => setNeed(item.id, part)} /></div>
                {!fixed && <button type="button" className="drop" aria-label={`Remove requirement ${index + 1}`} onClick={() => drop(item.id)}><Cross /></button>}
              </li>)}</ol>
              {!fixed && <button type="button" id="w-need-new" className="add" onClick={() => add("")}>{now.needs.length ? "Add another one" : "Add the first requirement"}</button>}
            </div></section>
            <section data-stage="decision"><h3>Who wins</h3><div className="says"><p id="w-wins" tabIndex={-1}>{now.way === "open" ? <>Of the works that meet every requirement, <Pick label="Who wins" value={now.wins} options={WINS} onChange={wins => change({ wins })} /> wins</> : "The work is paid when it meets every requirement"}{now.wins === "choice" || now.way !== "open" ? <>. I decide within <Pick label="Time to decide" value={now.decide} options={DAYS} onChange={decide => change({ decide })} /> and say why.</> : now.wins === "best" ? ". Vector measures it, and between equals the earlier one counts." : ". Vector decides it by the checks."}</p></div></section>
            <section data-stage="objections"><h3>If you disagree</h3><div className="says"><p>For <Pick label="Time to object" value={now.object} options={DAYS} onChange={object => change({ object })} /> after the decision, everybody who delivered can object. A reviewer then hears both sides and rules.</p>
              <p>Reviewers: <Pick id="w-reviewer-1" label="First reviewer" value={now.reviewers[0]} options={without(now.reviewers[1])} onChange={value => change({ reviewers: [value, now.reviewers[1]] })} /> and <Pick id="w-reviewer-2" label="Second reviewer" value={now.reviewers[1]} options={without(now.reviewers[0])} onChange={value => change({ reviewers: [now.reviewers[0], value] })} />. Both have to accept this text first.</p></div></section>
            <section data-stage="payout"><h3>What it pays</h3><div className="says"><p className="pays"><Word id="w-pays" label="The reward in TEST" value={now.pays} wide={3} placeholder="40" onText={value => change({ pays: value })} /> TEST <span>for one result</span></p><p>You pay it into escrow before the agreement opens. If nobody wins, it comes back to you.</p></div></section>
          </fieldset></Frozen>
          {fixed && <section className="said"><h3>Its fingerprint</h3><div><code>{now.fixed}</code><Copy value={now.fixed} label="Copy it" /></div></section>}
        </form>
        <aside className="terms-side">
          {!fixed ? <div className="ask"><h3>{missing.length ? "Still missing" : "Nothing is missing"}</h3>
            {missing.length ? <ul className="gaps" data-asked={asked || undefined}>{missing.map(item => <li key={item.id}><button type="button" onClick={() => goTo(item.id)}>{item.text}</button></li>)}</ul> : <p>From the moment you fix it, nobody can change a word. Not even you.</p>}
            <Button look={missing.length ? "quiet" : "main"} onClick={() => { void fix(); }}>Fix the text</Button></div>
            : <div className="ask"><h3 ref={side} tabIndex={-1}>{now.paid ? "It is open" : "Nobody can change it now"}</h3>
              <ol className="after">
                <li data-done><strong>The text is fixed</strong></li>
                <li data-done={now.accepted || undefined} data-now={!now.accepted || undefined}><strong>{now.accepted ? "Both reviewers accept it" : "Two reviewers read it"}</strong>{!now.accepted && <><p>They were asked just now. If one of them says no, you choose somebody else.</p><Button onClick={() => { change({ accepted: true }); setSays("Both reviewers accept."); }}>Let both accept</Button><p className="stand-in">Stands in for their answers</p></>}</li>
                <li data-done={now.paid || undefined} data-now={(now.accepted && !now.paid) || undefined}><strong>{now.paid ? `${now.pays} TEST are in escrow` : `You pay ${now.pays} TEST into escrow`}</strong>{now.accepted && !now.paid && (wallet ? <><p>{paying ? "Confirm it in your wallet." : `From ${wallet.slice(0, 6)}…${wallet.slice(-4)}. It comes back if nobody wins.`}</p><Button look="main" busy={paying} onClick={() => { if (paying) return; setPaying(true); window.setTimeout(() => { setPaying(false); change({ paid: true }); setSays("The agreement is open."); }, 1500); }}>{paying ? "Waiting for the wallet…" : `Pay ${now.pays} TEST`}</Button></> : <WalletForm pays />)}</li>
                <li data-now={now.paid || undefined}><strong>{now.paid ? "People and agents can find it" : "It opens"}</strong>{now.paid && <p>In the application it now stands in your workspace. This prototype keeps it on this page.</p>}</li>
              </ol>
              {!now.paid && <button type="button" className="inline" onClick={() => { change({ fixed: "", accepted: false }); setSays("You can write again."); }}>Withdraw it and write again</button>}
              {now.paid && <Button onClick={() => go("/workspace", "open")}>Back to the workspace</Button>}</div>}
          {!fixed && <div><h3>Then</h3><p>Two reviewers accept the text, you pay {Number(now.pays) > 0 ? `${now.pays} TEST` : "the reward"} into escrow, and it opens{now.way === "open" ? ` with ${lower(PLACES[now.places as 3])}` : ""}. Until then you can still withdraw it.</p></div>}
        </aside>
      </div></div>
    </>
  );
}

const without = (other: string) => Object.fromEntries(Object.entries(REVIEWERS).filter(([id]) => !id || id !== other)) as Record<string, string>;
const Cross = () => <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2L12 12M12 2L2 12" /></svg>;

/** What Vector has to know for a check, as the rest of the sentence. */
function Detail({ item, lower: less, onLower, onChange }: { item: Need; lower: Writing["lower"]; onLower: (value: Writing["lower"]) => void; onChange: (part: Partial<Need>) => void }) {
  const id = `w-need-${item.id}-a`, still = useContext(Frozen), a = (value: string) => onChange({ a: value });
  if (item.by === "words") return <>: at least <Word id={id} label="At least" value={item.a} placeholder="300" onText={a} /> and at most <Word label="At most" value={item.b} placeholder="600" onText={b => onChange({ b })} />.</>;
  if (item.by === "form") return <>. It needs the fields <Word id={id} label="Fields" mono wide={22} value={item.a} placeholder="customer, orders, total" onText={a} /></>;
  if (item.by === "tests") return <> with <Word id={id} label="Command" mono wide={9} value={item.a} placeholder="npm test" onText={a} /></>;
  if (item.by === "match" || item.by === "score") return <>{item.by === "score" ? " with a program: " : ": "}{item.a ? <><code>{item.a}</code>{!still && ", "}<FromDisk id={id} onFiles={files => a(files[0]?.name ?? "")}>choose another file</FromDisk>. </> : <><FromDisk id={id} onFiles={files => a(files[0]?.name ?? "")}>choose the file</FromDisk>. </>}{item.by === "match" ? "Nobody sees it." : <>A <Pick label="Which number is better" value={less} options={{ lower: "lower", higher: "higher" }} onChange={onLower} /> number is better.</>}</>;
  return null;
}
