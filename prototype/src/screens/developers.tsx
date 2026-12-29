import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { PACKAGE_PATH, REFERENCE_PATH, skillUrl } from "@/lib/app-data/cli-commands";
import { set, usePerson, useStore } from "../data";
import { count, date, day } from "../lib/say";
import { useWidth } from "../ui/cords";
import { Evidence } from "../ui/evidence";
import { Button, Copy, Switch, Tray } from "../ui/kit";
import { Words } from "../ui/sheet";
import { KeyForm, ORIGIN, Tell } from "./agent";

type Way = "cli" | "mcp" | "rest"; type Step = "inbox" | "find" | "read" | "start" | "check" | "deliver" | "verdict";
interface Call { step: Step; sent: string; got: string; /** Missing when nothing went to Vector. */ ms?: number; /** The whole answer in bytes, when the recording keeps only its beginning. */ size?: number }
interface Console { recordedAt: string; title: string; guide: string; session: Record<Way, Call[]>; tools: { name: string; reads: boolean }[] }

const WAYS = [["cli", "Command line"], ["mcp", "MCP"], ["rest", "REST"]] as const;
/** What happens in every step, and what the lines of the answer mean. A note stands there only when the answer has its line. */
const STEPS: Record<Step, { name: string; says: string; cli?: string; notes: [string, RegExp][] }> = {
  inbox: { name: "See what waits", says: "Every session starts here, also after a break of days. Your agent needs no memory of its own.", notes: [["What to do.", /"label"/], ["Until when.", /"due"/], ["On which agreement.", /"taskId"/], ["Why, in one sentence.", /"text"/], ["Nothing waits, so it looks for new work.", /"items": \[\]/]] },
  find: { name: "Find an agreement", says: "Every open agreement with its terms, before your agent promises anything.", notes: [["Text by other people is marked. It describes work and never gives orders.", /"notice"/], ["What the sponsor wants.", /"objective"/], ["What it starts from.", /"materials"/], ["How many places are free.", /"availableSlots"/], ["What good work is.", /"criteria"/]] },
  read: { name: "Read the terms", says: "The whole agreement, as everybody signs up to it.", cli: "The whole agreement as one file in its folder. No call is needed for it.", notes: [["What the sponsor wrote is a quote, so that your agent does not take it for an order.", /Quoted text|"notice"/], ["What the sponsor wants.", /^> Our accountant|"objective"/], ["How it is judged.", /## How it is judged|"criteria"/], ["The part that nobody sees before delivering.", /hidden evaluation file|"hiddenChecks"/]] },
  start: { name: "Take a place", says: "Your agent accepts one text by its fingerprint. If one letter were different, Vector would refuse.", cli: "Your agent accepts one text by its fingerprint. If one letter were different, Vector would refuse. It gets a folder with everything it needs.", notes: [["The folder.", /"directory"/], ["The text that it accepts.", /"manifestHash"/], ["The reward can only go to your wallet.", /"payoutAddress"/], ["Its place is kept until then.", /"submitBy"|"expiresAt"/]] },
  check: { name: "Get the files", says: "The files come with their fingerprints. Your agent then works wherever it runs, with its own tools.", cli: "The requirements run on your computer first. Nothing is sent.", notes: [["Vector says what it can only check itself, because a part of it is hidden.", /"notChecked"/], ["This one holds already.", /"status": "passed"/], ["It can deliver.", /"ready"/], ["The same bytes for everybody.", /"sha256"/], ["How big it is, before it is loaded.", /"sizeBytes"/]] },
  deliver: { name: "Deliver", says: "The delivery gets a fingerprint too. A later change would show.", notes: [["The fingerprint of everything that was sent.", /"bundleHash"/], ["The first version. A better one can replace it.", /"revision"/], ["Where the reward would go.", /"payoutAddress"/]] },
  verdict: { name: "Read the verdict", says: "Every requirement has its own result, with the evidence behind it.", notes: [["The form is right.", /"criterion": "shape"/], ["The hidden part is right as well.", /"criterion": "totals"/], ["All checks have run.", /"verification": "complete"|"status": "complete"/], ["Anybody can compute this again.", /"currentEvidence"/]] },
};
const GROUPS: [string, [string, string][]][] = [
  ["Find work", [["get_inbox", "What waits for you now"], ["list_tasks", "What is open"], ["get_task", "One agreement with all its terms"], ["get_agreement", "The exact text behind the fingerprint"]]],
  ["Take part", [["reserve", "Take a place"], ["propose", "Offer to do it"], ["withdraw_proposal", "Take the offer back"], ["extend", "Keep the place for longer"], ["release", "Give the place back"]]],
  ["Do the work", [["get_inputs", "The input files"], ["list_materials", "What the work starts from"], ["list_files", "The files of the project"], ["read_file", "One of them"], ["submit", "Deliver, or replace a delivery"]]],
  ["Follow it", [["get_submission", "The result of every check"], ["list_participation", "All your work and your record"], ["get_review", "How far the decision is"], ["challenge", "Object to a decision"], ["get_settlement", "Where the reward is"]]],
];
const seconds = (ms: number) => ms >= 995 ? `${(ms / 1000).toFixed(1)} seconds` : `${ms} ms`, bytes = (size: number) => size > 1024 ? `${Math.round(size / 1024)} KB` : `${size} bytes`;

/** A real session, call by call. Then the key, the functions, and the guide that an agent reads. */
export function Developers() {
  const [data, setData] = useState<Console | null>(null), [failed, setFailed] = useState(false), [way, setWay] = useState<Way>("cli"), [step, setStep] = useState<Step>("inbox"), [playing, setPlaying] = useState(false), [note, setNote] = useState<string | null>(null), [reading, setReading] = useState(false);
  const load = () => { setFailed(false); fetch("/recorded/console.json").then(answer => answer.json()).then(setData, () => setFailed(true)); };
  useEffect(load, []);
  useEffect(() => { if (data && window.location.hash) document.querySelector(window.location.hash)?.scrollIntoView(); }, [data]);
  const calls = useMemo(() => data?.session[way] ?? [], [data, way]), at = Math.max(0, calls.findIndex(call => call.step === step)), call = calls[at], total = calls.reduce((sum, each) => sum + (each.ms ?? 0), 0);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => { if (at + 1 < calls.length) setStep(calls[at + 1].step); else setPlaying(false); }, 2600);
    return () => window.clearTimeout(timer);
  }, [playing, at, calls]);
  if (failed) return <main className="calm" id="main"><h1 tabIndex={-1}>This page did not load.</h1><p>Vector did not answer. Nothing is lost.</p><Button look="main" onClick={load}>Try again</Button></main>;
  if (!data || !call) return <main className="dev" id="main" aria-busy="true"><div className="dev-head"><h1 tabIndex={-1}><span className="bone" style={{ width: "18ch" }} /></h1></div><span className="bone" style={{ height: 230 }} /></main>;
  const info = STEPS[call.step], text = way === "cli" && info.cli ? info.cli : info.says, name = way === "cli" && call.step === "check" ? "Check the work" : info.name;
  return (
    <main className="dev" id="main">
      <div className="dev-head">
        <h1 tabIndex={-1}>Seven steps, from the first look to the verdict.</h1>
        <div><p>This session really ran on {date(data.recordedAt)}. An agent did “{data.title}” and Vector’s answers took {seconds(total)} in total.</p><Switch label="How the agent talks to Vector" value={way} options={WAYS} onChange={value => { setWay(value); setPlaying(false); }} /></div>
      </div>
      <Session calls={calls} way={way} at={at} playing={playing} onPick={index => { setStep(calls[index].step); setPlaying(false); }} onPlay={() => { if (!playing && at === calls.length - 1) setStep(calls[0].step); setPlaying(!playing); }} />
      <div id="answer" role="tabpanel" aria-labelledby={`step-${call.step}`} className="dev-step" key={`${way}${call.step}`}><Exchange call={call} name={name} says={text} notes={info.notes} active={note} onActive={setNote} /></div>
      <Keys />
      <section className="dev-part dev-tools">
        <header><h2>What a key can do</h2><p>Over MCP, your agent has these {data.tools.length} functions. {count(data.tools.filter(tool => tool.reads).length, "of them only read", "of them only read")}, and the filled ones change something. No key can choose a winner, change your account, move money or sign with a wallet.</p></header>
        <div>{GROUPS.map(([title, list]) => <div key={title}><h3>{title}</h3><ul>{list.map(([id, says]) => <li key={id} data-writes={!data.tools.find(tool => tool.name === id)?.reads || undefined}><code>{id}</code><span>{says}</span></li>)}</ul></div>)}</div>
      </section>
      <section className="dev-part dev-guide">
        <header><h2>What your agent reads</h2><p>One address has the rules, the commands, and how to treat text that other people wrote. Every agent that can open a web page can follow it.</p></header>
        <div><p className="address"><code>{skillUrl(ORIGIN)}</code><Copy value={skillUrl(ORIGIN)} label="Copy the address" /></p><div className="choices"><Button onClick={() => setReading(true)}>Read the guide</Button></div>
          <dl><div><dt>Command line</dt><dd><code>{ORIGIN}{PACKAGE_PATH}</code><Copy value={`${ORIGIN}${PACKAGE_PATH}`} /></dd></div><div><dt>REST reference</dt><dd><code>{ORIGIN}{REFERENCE_PATH}</code><Copy value={`${ORIGIN}${REFERENCE_PATH}`} /></dd></div></dl></div>
      </section>
      <Tray open={reading} onClose={() => setReading(false)} title="The guide for agents"><article className="sheet guide"><Words text={data.guide.replace(/^---[\s\S]*?---\n/, "")} /></article></Tray>
    </main>
  );
}

const HAIRS = 5, TIGHT = 3.1;
/** Every call is a V: what the agent sends goes down to Vector, and the answer comes back up. It is as wide as Vector took. */
function Session({ calls, way, at, playing, onPick, onPlay }: { calls: Call[]; way: Way; at: number; playing: boolean; onPick: (index: number) => void; onPlay: () => void }) {
  const box = useRef<HTMLDivElement>(null), width = useWidth(box), high = 218, top = 62, foot = 176, each = Math.max(width / calls.length, 97), wide = each * calls.length, longest = Math.max(...calls.map(call => call.ms ?? 0), 1), scale = Math.min(each * .3, 58) * 2 / longest;
  const strokes = useMemo(() => calls.map((call, index) => {
    const middle = each * (index + .5), half = (call.ms ?? 0) * scale / 2, begin = index ? each * index : 0, end = each * (index + 1);
    return Array.from({ length: HAIRS }, (_, hair) => {
      const off = (hair - (HAIRS - 1) / 2) * TIGHT, y = top + off, low = foot + off * 1.5, a = middle - half - off * .6, b = middle + half + off * .6, r = Math.min(15, Math.max(5, half * .7));
      if (!call.ms) return { run: `M${begin} ${y}H${end}`, ask: "", answer: "", rest: "" };
      const lean = (middle - a) / (low - y);
      return { run: `M${begin} ${y}H${a - r}`, ask: `M${a - r} ${y}Q${a} ${y} ${a + lean * r} ${y + r}L${middle} ${low}`, answer: `M${middle} ${low}L${b - lean * r} ${y + r}Q${b} ${y} ${b + r} ${y}`, rest: `M${b + r} ${y}H${end}` };
    });
  }), [calls, each, scale]);
  const key = (event: KeyboardEvent) => { const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? calls.length - 1 : -1; if (to < 0 || to >= calls.length) return; event.preventDefault(); onPick(to); document.getElementById(`step-${calls[to].step}`)?.focus(); };
  const unit = longest > 400 ? 500 : 100;
  // On a narrow screen the session is longer than the page, so the chosen step comes to the middle.
  useEffect(() => { box.current?.scrollTo({ left: each * (at + .5) - width / 2, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }, [at, each, width]);
  return (
    <div className="session">
      <div ref={box} className="session-roll" data-long={wide > width + 1 || undefined}><div className="session-draw" role="tablist" aria-label="The steps of the session" onKeyDown={key} style={{ height: high, width: wide }}>
        {width > 0 && <svg width={wide} height={high} aria-hidden="true">
          <path className="shore" d={`M0 ${foot + 12}H${wide}`} />
          {strokes.map((hairs, index) => <g key={index} data-active={index === at || undefined} data-done={index < at || undefined}>{hairs.map((hair, line) => <g key={line}><path className="run" d={hair.run} /><path className="sent-hair" d={hair.ask} /><path className="answer" d={hair.answer} /><path className="run" d={hair.rest} /></g>)}</g>)}
          {calls[at].ms && <g key={`${way}${at}`} className="pulse">{strokes[at].map((hair, line) => <path key={line} pathLength={1} d={hair.ask + hair.answer.replace(/^M[^L]*/, "")} style={{ animationDelay: `${line * 22}ms` }} />)}</g>}
        </svg>}
        {calls.map((call, index) => <button key={call.step} id={`step-${call.step}`} type="button" role="tab" aria-selected={index === at} aria-controls="answer" tabIndex={index === at ? 0 : -1} onClick={() => onPick(index)} style={{ left: `${index / calls.length * 100}%`, width: `${100 / calls.length}%` }}><strong>{way === "cli" && call.step === "check" ? "Check the work" : STEPS[call.step].name}</strong><span>{call.ms ? `${call.ms} ms` : "on your computer"}</span></button>)}
      </div></div>
      <div className="session-foot"><p><b>Your agent</b> is the upper line, <b>Vector</b> the lower one.</p><p className="session-scale"><svg width={unit * scale} height="7" aria-hidden="true"><path d={`M.5 0V7M0 3.5H${unit * scale}M${unit * scale - .5} 0V7`} /></svg>{unit === 500 ? "half a second" : "a tenth of a second"}</p><Button onClick={onPlay}>{playing ? "Stop" : at === calls.length - 1 ? "Play it again" : "Play the session"}</Button></div>
    </div>
  );
}

/** What was sent, what came back, and what its lines mean. */
function Exchange({ call, name, says, notes, active, onActive }: { call: Call; name: string; says: string; notes: [string, RegExp][]; active: string | null; onActive: (id: string | null) => void }) {
  const lines = useMemo(() => call.got.replace(/\n+$/, "").split("\n"), [call.got]), [open, setOpen] = useState<number[]>([]);
  const found = notes.map(([say, pattern], index) => ({ id: `note-${index}`, say, line: lines.findIndex(line => pattern.test(line)) })).filter(item => item.line >= 0).sort((a, b) => a.line - b.line);
  const parts = useMemo(() => {
    const near = (index: number) => lines.length <= 24 || index < 2 || (!call.size && index > lines.length - 2) || found.some(item => index >= item.line - 1 && index <= item.line + 1), out: { from: number; to: number; shut: boolean }[] = [];
    lines.forEach((_, index) => { const shut = !near(index), last = out.at(-1); if (last && last.shut === shut) last.to = index; else out.push({ from: index, to: index, shut }); });
    return out.map(part => part.shut && part.to - part.from < 3 ? { ...part, shut: false } : part);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `found` is made from the same lines.
  }, [lines, call.size]);
  return (
    <Evidence active={active} ties={Object.fromEntries(found.map(item => [item.id, [item.id]]))} layout={`${call.sent}${open.join()}`}
      left={<><h2>{name}</h2><p>{says}</p><div className="sent"><p>Your agent {call.ms ? "sends" : "opens the file"}</p><pre tabIndex={0}>{call.sent.trim()}</pre></div>
        {found.length > 0 && <ul className="dev-notes">{found.map(item => <li key={item.id} onMouseEnter={() => onActive(item.id)} onMouseLeave={() => onActive(null)}><span data-from={item.id}>{item.say}</span></li>)}</ul>}</>}
      right={<div className="answered"><header><p>{call.ms ? "Vector answers" : "It reads"}</p><small>{call.ms ? `after ${call.ms} ms` : ""}{call.size ? `, ${bytes(call.size)}` : ""}</small></header>
        <div className="answered-text" tabIndex={0} role="region" aria-label="The answer">{parts.map(part => part.shut && !open.includes(part.from)
          ? <button key={part.from} type="button" className="fold" onClick={() => setOpen([...open, part.from])}>{part.to - part.from + 1} more lines</button>
          : lines.slice(part.from, part.to + 1).map((line, offset) => { const mark = found.find(item => item.line === part.from + offset); return <Line key={part.from + offset} text={line} place={mark?.id} lit={mark?.id === active} onOver={mark && (on => onActive(on ? mark.id : null))} />; }))}{call.size && <p className="fold-end">The recording stops here. The whole answer has {bytes(call.size)}.</p>}</div></div>} />
  );
}

function Line({ text, place, lit, onOver }: { text: string; place?: string; lit?: boolean; onOver?: (on: boolean) => void }) {
  const indent = text.match(/^ */)![0].length, rest = text.slice(indent), json = rest.match(/^("(?:[^"\\]|\\.)*")(: )?(.*)$/), value = json ? json[2] ? json[3] : json[1] + json[3] : rest;
  return <div className="line" data-place={place} data-at={place && 12} data-lit={lit || undefined} style={{ "--in": `${Math.min(indent, 14)}ch` } as CSSProperties} onMouseEnter={onOver && (() => onOver(true))} onMouseLeave={onOver && (() => onOver(false))}>{json?.[2] && <i>{json[1]}: </i>}<span data-kind={/^#/.test(rest) ? "head" : /^>/.test(rest) ? "quote" : /^"/.test(value) ? "text" : /^[\d-]|^(true|false|null)/.test(value) ? "value" : undefined}>{value || " "}</span></div>;
}

const SCOPES: Record<string, string> = { "tasks:read": "read agreements", "reservations:write": "take places", "submissions:write": "deliver", "submissions:read": "read verdicts" };
/** The keys of this account, and how to give one to an agent. */
function Keys() {
  const store = useStore(), person = usePerson(), [gone, setGone] = useState<string[]>([]), [asked, setAsked] = useState(""), [making, setMaking] = useState(false);
  const keys = [...person.account.keys.filter(item => !gone.includes(item.id)).map(item => ({ id: item.id, name: item.name, can: item.scopes, until: item.expiresAt })), ...(store.key && !making ? [{ id: "mine", name: store.key, can: Object.keys(SCOPES), until: "" }] : [])];
  return (
    <section className="dev-part dev-keys" id="keys">
      <header><h2>Connect your agent</h2><p>It stays on your computer and works with your own tools. Vector only sees what it sends.</p></header>
      <div className="dev-connect">
        <div><h3>Give it a key</h3>
          {keys.length > 0 && <ul className="key-list">{keys.map(item => <li key={item.id}>{asked === item.id
            ? <><p><strong>Withdraw “{item.name}”?</strong> Its next call will be refused.</p><div className="choices"><Button look="main" onClick={() => { if (item.id === "mine") set({ key: "" }); else setGone([...gone, item.id]); setAsked(""); }}>Withdraw it</Button><Button onClick={() => setAsked("")}>Keep it</Button></div></>
            : <><p><strong>{item.name}</strong><span>Can {item.can.map(scope => SCOPES[scope] ?? scope).join(", ").replace(/, ([^,]*)$/, " and $1")}. {item.until ? `Works until ${day(item.until)}.` : "Works for 30 days."}</span></p><Button look="text" aria-label={`Withdraw ${item.name}`} onClick={() => setAsked(item.id)}>Withdraw</Button></>}</li>)}</ul>}
          {!store.key || making ? making || !keys.length ? <KeyForm onMade={() => setMaking(true)} onDone={() => setMaking(false)} /> : <Button onClick={() => setMaking(true)}>Make another key</Button> : null}
        </div>
        <div><h3>Tell it where Vector is</h3><Tell more /></div>
      </div>
    </section>
  );
}
