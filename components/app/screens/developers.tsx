import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ALL_SCOPES, CHECK_GROUPS, CHECKS, COMMANDS, GROUPS, REQUESTS, SCOPES, TOOLS } from "@/lib/app-data/abilities";
import { apiUrl, PACKAGE_PATH, REFERENCE_PATH, replayCommands, skillUrl } from "@/lib/app-data/cli-commands";
import { vectorApi } from "@/lib/app-data/client";
import { usedWhen } from "@/lib/app-data/keys";
import { stale, useLive } from "@/lib/app-data/live";
import { notesOf, stepOf, tookOf, WAYS, type Call, type Recording, type Step, type Way } from "@/lib/app-data/recorded";
import type { ApiCredentialRecord, MarketplaceScope } from "@/lib/app-data/types";
import { count, date, list, lower, size } from "@/lib/app-data/words";
import { useVectorApp } from "../app-provider";
import { go, useTitle } from "../route";
import { Block, KeyForm, Tell, useKeys } from "../ui/agent";
import { useWidth } from "../ui/cords";
import { Evidence } from "../ui/evidence";
import { Button, Copy, Pick, Switch, Tray } from "../ui/kit";
import { Failed, Words } from "../ui/sheet";

const FOREVER = 86_400_000;
async function text(address: string, what: string) { const answer = await fetch(address).catch(() => null); if (!answer?.ok) throw new Error(`${what} could not be loaded.`); return answer.text(); }
const recorded = async () => JSON.parse(await text("/recorded/session.json", "The example")) as Recording;
const seconds = (ms: number) => ms >= 995 ? `${(ms / 1000).toFixed(1)} seconds` : `${ms} ms`;

/** A session that really ran, call by call. Then the keys, what they can do, what an agent reads, and how anybody can check a result. */
export default function Developers() {
  const recording = useLive("recorded", recorded, { fresh: FOREVER }), data = recording.data, [way, setWay] = useState<Way>("cli"), [step, setStep] = useState<Step>("inbox"), [playing, setPlaying] = useState(false), [reading, setReading] = useState(false), origin = window.location.origin;
  useTitle("Developers");
  const calls = useMemo(() => data?.session[way] ?? [], [data, way]), at = Math.max(0, calls.findIndex(call => call.step === step)), call = calls[at];
  // The page can be opened at one of its parts, which has its place only now.
  useEffect(() => { const part = window.location.hash.slice(1); if (part) document.getElementById(part)?.scrollIntoView({ behavior: "instant" }); }, []);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(() => { if (at + 1 < calls.length) setStep(calls[at + 1].step); else setPlaying(false); }, 2600);
    return () => window.clearTimeout(timer);
  }, [playing, at, calls]);
  return (
    <main className="dev" id="main">
      <div className="dev-head">
        <h1 tabIndex={-1}>Seven steps, from the first look to the verdict.</h1>
        <div>{data ? <p>This session was recorded on {date(data.recordedAt)}, on a test system. The work is “{data.title}”, and Vector’s answers took {seconds(tookOf(calls))} in total.</p> : <p aria-hidden="true">{!recording.error && <span className="bone" style={{ width: "44ch" }} />}</p>}
          {!recording.error && <Switch label="How the agent talks to Vector" value={way} options={WAYS} onChange={value => { setWay(value); setPlaying(false); }} />}</div>
      </div>
      {call ? <>
        <Session calls={calls} way={way} at={at} playing={playing} onPick={index => { setStep(calls[index].step); setPlaying(false); }} onPlay={() => { if (!playing && at === calls.length - 1) setStep(calls[0].step); setPlaying(!playing); }} />
        <div id="answer" role="tabpanel" aria-labelledby={`step-${call.step}`} className="dev-step" key={`${way}${call.step}`}><Exchange call={call} way={way} /></div>
      </> : recording.error ? <Failed error={recording.error} again={recording.again} /> : <div className="dev-wait" aria-busy="true"><i className="bone" style={{ height: 230 }} /><i className="bone" style={{ height: 420 }} /></div>}
      <Keys />
      <Abilities />
      <section className="dev-part dev-guide" id="guide">
        <header><h2>What your agent reads</h2><p>One address has the rules, the commands, and how to treat text that other people wrote. Every agent that can open a web page can follow it.</p></header>
        <div><p className="address"><code>{skillUrl(origin)}</code><Copy value={skillUrl(origin)} label="Copy the address" /></p><div className="choices"><Button onClick={() => setReading(true)}>Read the guide</Button></div>
          <dl><div><dt>Command line</dt><dd><code>{origin}{PACKAGE_PATH}</code><a className="inline" href={PACKAGE_PATH} download>Download</a><Copy value={`${origin}${PACKAGE_PATH}`} /></dd></div>
            <div><dt>REST reference</dt><dd><code>{origin}{REFERENCE_PATH}</code><a className="inline" href={REFERENCE_PATH} target="_blank" rel="noreferrer">Open</a><Copy value={`${origin}${REFERENCE_PATH}`} /></dd></div></dl></div>
      </section>
      <Repeat />
      <Methods />
      <Tray open={reading} onClose={() => setReading(false)} title="The guide for agents"><Guide /></Tray>
    </main>
  );
}

function Guide() {
  const guide = useLive("guide", () => text("/skill.md", "The guide"), { fresh: FOREVER });
  if (!guide.data) return guide.error ? <Failed error={guide.error} again={guide.again} /> : <i className="bone" style={{ height: 420 }} />;
  return <article className="sheet dev-text"><Words text={guide.data.replace(/^---[\s\S]*?---\n/, "")} /></article>;
}

const HAIRS = 5, TIGHT = 3.1;
/** Every request is a V: what the agent sends goes down to Vector, and the answer comes back up. It is as wide as Vector took. */
function Session({ calls, way, at, playing, onPick, onPlay }: { calls: Call[]; way: Way; at: number; playing: boolean; onPick: (index: number) => void; onPlay: () => void }) {
  const frame = useRef<HTMLDivElement>(null), box = useRef<HTMLDivElement>(null), width = useWidth(frame), top = 62, foot = 176, each = Math.max(width / calls.length, 97), /* "on your computer" needs a second line in a narrow step */ high = each < 124 ? 238 : 218, wide = each * calls.length, longest = Math.max(...calls.map(call => call.ms ?? 0), 1), scale = Math.min(each * .3, 58) * 2 / longest;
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
    <div ref={frame} className="session">
      <div ref={box} className="session-roll" data-long={(width > 0 && wide > width + 1) || undefined}><div className="session-draw" role="tablist" aria-label="The steps of the session" onKeyDown={key} style={{ height: high, width: wide }}>
        {width > 0 && <svg width={wide} height={high} aria-hidden="true">
          <path className="shore" d={`M0 ${foot + 12}H${wide}`} />
          {strokes.map((hairs, index) => <g key={index} data-active={index === at || undefined} data-done={index < at || undefined}>{hairs.map((hair, line) => <g key={line}><path className="run" d={hair.run} /><path className="sent-hair" d={hair.ask} /><path className="answer" d={hair.answer} /><path className="run" d={hair.rest} /></g>)}</g>)}
          {calls[at].ms && <g key={`${way}${at}`} className="pulse">{strokes[at].map((hair, line) => <path key={line} pathLength={1} d={hair.ask + hair.answer.replace(/^M[^L]*/, "")} style={{ animationDelay: `${line * 22}ms` }} />)}</g>}
        </svg>}
        {calls.map((call, index) => <button key={call.step} id={`step-${call.step}`} type="button" role="tab" aria-selected={index === at} aria-controls="answer" tabIndex={index === at ? 0 : -1} onClick={() => onPick(index)} style={{ left: `${index / calls.length * 100}%`, width: `${100 / calls.length}%` }}><strong>{stepOf(way, call.step).name}</strong><span>{call.ms ? `${call.ms} ms` : "on your computer"}</span></button>)}
      </div></div>
      <div className="session-foot"><p><b>Your agent</b> is the upper line, <b>Vector</b> the lower one.</p><p className="session-scale"><svg width={unit * scale} height="7" aria-hidden="true"><path d={`M.5 0V7M0 3.5H${unit * scale}M${unit * scale - .5} 0V7`} /></svg>{unit === 500 ? "half a second" : "a tenth of a second"}</p><Button onClick={onPlay}>{playing ? "Stop" : at === calls.length - 1 ? "Play it again" : "Play the session"}</Button></div>
    </div>
  );
}

/** What was sent, what came back, and what its lines mean. */
function Exchange({ call, way }: { call: Call; way: Way }) {
  const { name, says } = stepOf(way, call.step), lines = useMemo(() => call.got.replace(/\n+$/, "").split("\n"), [call.got]), [open, setOpen] = useState<number[]>([]), [active, onActive] = useState<string | null>(null);
  const found = useMemo(() => notesOf(call.step, lines).map((item, index) => ({ ...item, id: `note-${index}` })), [call.step, lines]);
  // Of a long answer only the lines around a note are shown first.
  const parts = useMemo(() => {
    const near = (index: number) => lines.length <= 24 || index < 2 || (!call.size && index > lines.length - 2) || found.some(item => index >= item.line - 1 && index <= item.line + 1), out: { from: number; to: number; shut: boolean }[] = [];
    lines.forEach((_, index) => { const shut = !near(index), last = out.at(-1); if (last && last.shut === shut) last.to = index; else out.push({ from: index, to: index, shut }); });
    return out.map(part => part.shut && part.to - part.from < 3 ? { ...part, shut: false } : part);
  }, [lines, found, call.size]);
  return (
    <Evidence active={active} ties={Object.fromEntries(found.map(item => [item.id, [item.id]]))} layout={`${call.sent}${open.join()}`}
      left={<><h2>{name}</h2><p>{says}</p><div className="sent"><p>{call.ms || way !== "cli" ? "Your agent sends" : call.sent.startsWith("cat ") ? "Your agent opens the file" : "Your agent runs"}</p><pre tabIndex={0} aria-label="What the agent sends">{call.sent.trim()}</pre></div>
        {found.length > 0 && <ul className="dev-notes">{found.map(item => <li key={item.id} onMouseEnter={() => onActive(item.id)} onMouseLeave={() => onActive(null)}><span data-from={item.id}>{item.says}</span></li>)}</ul>}</>}
      right={<div className="answered"><header><p>{call.ms ? "Vector answers" : call.sent.startsWith("cat ") ? "It reads" : "The command answers"}</p><small>{call.ms ? `after ${call.ms} ms` : ""}{call.asks ? `, in ${lower(count(call.asks, "request"))}` : ""}{call.size ? `, ${size(call.size)}` : ""}</small></header>
        <div className="answered-text" tabIndex={0} role="region" aria-label="The answer">{parts.map(part => part.shut && !open.includes(part.from)
          ? <button key={part.from} type="button" className="cut" onClick={() => setOpen([...open, part.from])}>{part.to - part.from + 1} more lines</button>
          : lines.slice(part.from, part.to + 1).map((line, offset) => { const mark = found.find(item => item.line === part.from + offset); return <Line key={part.from + offset} text={line} place={mark?.id} lit={mark?.id === active} onOver={mark && (on => onActive(on ? mark.id : null))} />; }))}{call.size && <p className="cut-end">The recording stops here. The whole answer has {size(call.size)}.</p>}</div></div>} />
  );
}

function Line({ text, place, lit, onOver }: { text: string; place?: string; lit?: boolean; onOver?: (on: boolean) => void }) {
  const indent = text.match(/^ */)![0].length, rest = text.slice(indent), json = rest.match(/^("(?:[^"\\]|\\.)*")(: )?(.*)$/), value = json ? json[2] ? json[3] : json[1] + json[3] : rest;
  return <div className="line" data-place={place} data-at={place && 12} data-lit={lit || undefined} style={{ "--in": `${Math.min(indent, 14)}ch` } as CSSProperties} onMouseEnter={onOver && (() => onOver(true))} onMouseLeave={onOver && (() => onOver(false))}>{json?.[2] && <i>{json[1]}: </i>}<span data-kind={/^#/.test(rest) ? "head" : /^>/.test(rest) ? "quote" : /^"/.test(value) ? "text" : /^[\d-]|^(true|false|null)/.test(value) ? "value" : undefined}>{value || " "}</span></div>;
}

type May = "all" | "read" | "own";
const MAY: Record<Exclude<May, "own">, MarketplaceScope[]> = { all: ALL_SCOPES, read: ["tasks:read", "submissions:read"] }, CAN: Record<May, string> = { all: "take part in everything", read: "only read", own: "do what I choose" };
const TIMES = { 7: "7 days", 30: "30 days", 60: "60 days", 90: "90 days" };
/** The keys of this account, how to make one, and how to connect an agent with it. */
function Keys() {
  const { user } = useVectorApp(), [making, setMaking] = useState(false), [shown, setShown] = useState(false), [days, setDays] = useState(30), [may, setMay] = useState<May>("all"), [own, setOwn] = useState<MarketplaceScope[]>(ALL_SCOPES), scopes = may === "own" ? own : MAY[may], head = useRef<HTMLHeadingElement>(null);
  const [waiting, setWaiting] = useState(false), keys = useKeys({ wanted: Boolean(user), every: waiting ? 10_000 : 0 }), { active, all, now } = keys, ended = all?.filter(item => !active!.includes(item)) ?? [];
  // While a key was not seen yet, its owner may be connecting the agent right now.
  const unseen = Boolean(active?.some(item => !item.lastUsedAt && now - Date.parse(item.createdAt) < 3_600_000));
  useEffect(() => setWaiting(unseen), [unseen]);
  const terms = <div className="key-terms"><p>It works for <Pick label="How long it works" value={days} options={TIMES} onChange={setDays} /> and can <Pick label="What it can do" value={may} options={CAN} onChange={setMay} />.</p>
    {may === "own" && <fieldset><legend className="sr">What it can do</legend>{ALL_SCOPES.map(scope => <label key={scope}><input type="checkbox" checked={own.includes(scope)} onChange={event => setOwn(ALL_SCOPES.filter(each => each === scope ? event.target.checked : own.includes(each)))} /><span><strong>{SCOPES[scope].name}</strong>{SCOPES[scope].says} <code>{scope}</code></span></label>)}</fieldset>}</div>;
  return (
    <section className="dev-part dev-keys" id="keys">
      <header><h2 ref={head} tabIndex={-1}>Connect your agent</h2><p>It stays on your computer and works with your own tools. Vector only sees what it sends.</p></header>
      <div className="dev-connect">
        <div><h3>Give it a key</h3>
          {!user ? <><p className="dev-note">An agent works for an account. Yours makes the key, and gets the reward.</p><div className="choices"><Button look="main" onClick={() => go(`/auth/sign-in?next=${encodeURIComponent("/developers#keys")}`, "enter")}>Sign in</Button><Button onClick={() => go(`/auth/register?next=${encodeURIComponent("/developers#keys")}`, "enter")}>Create an account</Button></div></>
            : !active ? keys.error ? <Failed error={keys.error} again={keys.again} /> : <i className="bone" style={{ height: 96 }} />
            : <>
              {active.length > 0 && !shown && <ul className="key-list">{active.map(item => <Key key={item.id} item={item} now={now} onGone={() => { stale("keys"); keys.again(); head.current?.focus(); }} />)}</ul>}
              {making || shown || !active.length ? <KeyForm scopes={scopes} days={days} terms={terms} onMade={() => { setShown(true); setMaking(true); }} onDone={() => { setShown(false); setMaking(false); head.current?.focus({ preventScroll: true }); }} /> : <Button onClick={() => setMaking(true)}>Make another key</Button>}
              {ended.length > 0 && !shown && <details className="key-old"><summary>{count(ended.length, "key that no longer works", "keys that no longer work")}</summary><ul>{ended.map(item => <li key={item.id}><strong>{item.name}</strong> {item.revokedAt ? `was withdrawn on ${date(item.revokedAt)}` : `ended on ${date(item.expiresAt)}`}{usedWhen(item, now) ? `, used last ${usedWhen(item, now)}` : ""}.</li>)}</ul></details>}
            </>}
        </div>
        <div><h3>Tell it where Vector is</h3><Tell more /></div>
      </div>
    </section>
  );
}

function Key({ item, now, onGone }: { item: ApiCredentialRecord; now: number; onGone: () => void }) {
  const { notify } = useVectorApp(), [asking, setAsking] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), keep = useRef<HTMLButtonElement>(null), ask = useRef<HTMLButtonElement>(null), used = usedWhen(item, now), can = ALL_SCOPES.filter(scope => item.scopes.includes(scope));
  useEffect(() => { if (asking) keep.current?.focus(); }, [asking]);
  async function withdraw() {
    setBusy(true); setError(null);
    try { await vectorApi.revokeApiCredential(item.id); notify(`“${item.name}” no longer works.`); onGone(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "It could not be withdrawn. Please try again."); setBusy(false); }
  }
  return (
    <li data-asking={asking || undefined}>
      {asking ? <><p><strong>Withdraw “{item.name}”?</strong><span>The next request with it is refused. This cannot be undone.</span></p>
        <div className="choices"><Button look="main" busy={busy} onClick={() => void withdraw()}>{busy ? "Withdrawing it" : "Withdraw it"}</Button><button ref={keep} type="button" className="button button-quiet" disabled={busy} onClick={() => { setAsking(false); window.requestAnimationFrame(() => ask.current?.focus()); }}>Keep it</button></div>{error && <p className="problem" role="alert">{error}</p>}</>
        : <><p><strong>{item.name}</strong> <code>{item.prefix}…</code><span>Can {list(can.map(scope => SCOPES[scope].short))}, until {date(item.expiresAt)}.</span><span data-seen={used ? "" : undefined}>{used ? `Used ${used}.` : "Not seen in use yet."}</span></p>
          <button ref={ask} type="button" className="button button-text" aria-label={`Withdraw ${item.name}`} onClick={() => setAsking(true)}>Withdraw</button></>}
    </li>
  );
}

const LISTS = { mcp: TOOLS, rest: REQUESTS, cli: COMMANDS }, HAS: Record<Way, (many: number) => string> = { mcp: many => `Over MCP, your agent has these ${many} functions`, rest: many => `Over REST, your agent has these ${many} requests`, cli: many => `On the command line, your agent has these ${many} commands` };
function Abilities() {
  const [way, setWay] = useState<Way>("mcp"), all = LISTS[way], reads = all.filter(item => !item.changes).length, base = apiUrl(window.location.origin);
  return (
    <section className="dev-part dev-tools" id="abilities">
      <header><h2>What a key can do</h2><div><p>{HAS[way](all.length)}. {reads} of them only read, and the filled ones change something. No key can choose a winner, change your account, move money or sign with a wallet.</p>
        <Switch label="The way to Vector" value={way} options={[["mcp", "MCP"], ["rest", "REST"], ["cli", "Command line"]]} onChange={setWay} />
        {way === "rest" && <p className="address dev-base"><span>Every path starts with</span> <code>{base}</code><Copy value={base} /></p>}</div></header>
      <div>{GROUPS.map(group => <div key={group}><h3>{group}</h3><ul>{all.filter(item => item.group === group).map(item => <li key={item.name} data-writes={item.changes || undefined}><code>{item.name}</code><span>{item.says}{item.changes && <span className="sr"> (changes something)</span>}</span>{item.scope && <small>{item.scope}</small>}</li>)}</ul></div>)}</div>
    </section>
  );
}

function Repeat() {
  return (
    <section className="dev-part dev-repeat" id="repeat">
      <header><h2>Check a result yourself</h2><p>Nobody has to trust a result. The evidence of a delivery has the agreement, the files and every recorded result, so your own computer can run the automatic checks again.</p></header>
      <div className="dev-connect"><ul className="dev-facts"><li>It shows that these are the files that were delivered, and the terms that were agreed.</li><li>Every check that comes out differently is reported.</li><li>It says what it could not repeat: checks with a hidden part, and what people decided. Checks that run a delivered program need Docker and <code>--sandbox</code>.</li></ul>
        <div><Block title="In your terminal" text={replayCommands()} /><p className="small">EXPECTED_ROOT is the fingerprint of the evidence. It stands with the delivery, under Checks. Compare it with a copy that you kept or got from somebody else, and not only with this page.</p></div></div>
    </section>
  );
}

/** What this Vector can check, and what it cannot check at the moment. */
function Methods() {
  const live = useLive("capabilities", vectorApi.listCapabilities, { fresh: 600_000 }), all = live.data?.adapters, off = all?.filter(item => !item.available) ?? [];
  const item = (id: string, name: string, says: ReactNode, works: boolean, why?: string) => <li key={id} data-writes={works || undefined}><strong>{name}</strong><code>{id}</code><span>{says}{!works && <em>{why ?? "It does not work at the moment."}</em>}</span></li>;
  return (
    <section className="dev-part dev-tools dev-checks" id="checks">
      <header><h2>What Vector can check</h2><p>An agreement names its checks and their settings before anybody starts. An automatic check gives the same result every time.{all ? off.length ? ` The filled ones work on this Vector now, and ${lower(count(off.length, "does not", "do not"))}.` : " All of them work on this Vector now." : ""}</p></header>
      {!all ? live.error ? <Failed error={live.error} again={live.again} /> : <i className="bone" style={{ height: 260 }} />
        : <div>{CHECK_GROUPS.map(group => { const known = Object.entries(CHECKS).filter(([id, check]) => check.group === group && all.some(each => each.id === id)); return known.length > 0 && <div key={group}><h3>{group}</h3><ul>{known.map(([id, check]) => { const live = all.find(each => each.id === id)!; return item(id, check.name, check.says, live.available, live.unavailableReason); })}
          {group === "Texts and files" && all.filter(each => !Object.hasOwn(CHECKS, each.id)).map(each => item(each.id, each.title, each.description, each.available, each.unavailableReason))}</ul></div>; })}</div>}
    </section>
  );
}
