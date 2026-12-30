import { useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent, type UIEvent } from "react";
import { byParticipant, participantName } from "@/lib/app-data/participants";
import type { CandidateView } from "@/lib/app-data/types";
import { document, file, set, useStore } from "../../data";
import { how, PERSON, state, wins } from "../../lib/judge";
import { count, date, lower, noun } from "../../lib/say";
import { Button, Switch, Tray } from "../../ui/kit";
import { ends } from "../../ui/paper";
import { Delivered, Design } from "../../ui/sheet";
import { saidBy } from "./checks";
import { Head, Mark, Reason, short, type StageProps } from "./shared";

type View = "side" | "over" | "use";
const VIEWS = [["side", "Side by side"], ["over", "One over the other"], ["use", "In use"]] as const;
type Verdict = "passed" | "failed";

/** All works on one table: the works in columns, the requirements in rows, and in every cell whether it holds. */
export function Decision(props: StageProps) {
  const { id, terms, person, role, entry, onThread } = props, store = useStore(), review = person.reviews[id], entries = useMemo(() => review ? byParticipant(review) : [], [review]);
  const [view, setView] = useState<View>("side"), [marks, setMarks] = useState<Record<string, Verdict>>({}), [tray, setTray] = useState<string | null>(null), [reason, setReason] = useState(""), [tried, setTried] = useState(false), table = useRef<HTMLTableElement>(null), follows = useRef(false);
  const [one, many] = noun(terms), picture = terms.deliverables.some(item => item.name === "design.png"), plan = (person.materials[id] ?? []).find(item => /\.png$/.test(item.name))?.name;
  if (terms.selection.method !== "sponsor-choice") return <Automatic {...props} />;
  if (!entries.length) return <Head title="There is nothing to decide yet">{terms.selection.rules}</Head>;
  const chosen = review.nomination ?? null, winner = chosen?.id ?? review.current?.winner ?? null, mine = role === "sponsor" && review.stage === "sponsor-review", can = mine && !chosen, eligible = entries.filter(item => item.eligibility === "eligible");
  const name = (item: CandidateView) => item.id === review.ownSubmission ? "Yours" : participantName(review, item.id), text = !picture && terms.deliverables[0].name;
  const over = picture && view === "over" && entries.length > 1;
  const openOf = (item: CandidateView) => terms.criteria.filter(each => each.method === PERSON && !["passed", "failed"].includes(state(item, each.id))), left = entries.reduce((sum, item) => sum + openOf(item).filter(each => !marks[`${item.id}/${each.id}`]).length, 0);

  function keys(event: KeyboardEvent<HTMLTableElement>) {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-cell]");
    if (!cell || (event.target as HTMLElement).tagName === "TEXTAREA" || event.metaKey || event.ctrlKey || event.altKey) return;
    const [row, column] = cell.dataset.cell!.split(",").map(Number), step = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[event.key];
    if (step) {
      event.preventDefault(); event.stopPropagation();
      for (let r = row + step[0], c = column + step[1]; r >= 0 && c >= 0 && r < terms.criteria.length && c < entries.length; r += step[0], c += step[1]) { const next = table.current?.querySelector<HTMLElement>(`[data-cell="${r},${c}"] button`); if (next) { next.focus(); return; } }
    }
    const pressed = event.key.toLowerCase();
    if (pressed === "y" || pressed === "n") { event.preventDefault(); setMarks(from => ({ ...from, [cell.dataset.mark!]: pressed === "y" ? "passed" : "failed" })); }
    if (event.key === "Enter" && !(event.target as HTMLElement).matches("button:not([data-verdict])")) { event.preventDefault(); table.current?.querySelector<HTMLElement>(`[data-why="${column}"] textarea`)?.focus(); }
  }
  /** Texts next to each other are read together, so they scroll together. */
  function together(event: UIEvent<HTMLDivElement>) {
    if (follows.current) return;
    follows.current = true; const from = event.currentTarget, part = from.scrollTop / Math.max(1, from.scrollHeight - from.clientHeight);
    table.current?.querySelectorAll<HTMLElement>(".table-text").forEach(each => { if (each !== from) each.scrollTop = part * (each.scrollHeight - each.clientHeight); });
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => { follows.current = false; }));
  }
  function choose(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (short(reason)) return;
    set({ chosen: { ...store.chosen, [id]: { id: tray!, reason: reason.trim() } } }); setTray(null); props.say(`You chose ${participantName(review, tray!)}.`, true);
  }
  const heads = entries.map(item => <th key={item.id} scope="col" data-lit={winner === item.id || undefined} data-dim={(winner && winner !== item.id) || undefined} data-asked={entry === item.id || undefined}>
            {over ? null : picture ? view === "use" && plan ? <InUse plan={file(`${id}/${plan}`)!} design={item.id} name={name(item)} /> : <div className="print" data-fly={`work@${item.id}`}><Design id={item.id} alt={`Design by ${name(item)}`} /></div>
              : <div className="table-text sheet" tabIndex={0} role="region" aria-label={`The ${one} by ${name(item)}`} onScroll={together}><Delivered id={item.id} name={text || ""} /></div>}
            <span className="judging-name">{name(item)}{winner === item.id && <em>wins</em>}</span>
          </th>);
  return (
    <>
      <div className="table-box"><table ref={table} className="judging" data-view={view} data-count={entries.length} style={{ "--count": entries.length } as CSSProperties} onKeyDown={keys}>
        <thead><tr>
          <td className="judging-say" rowSpan={over ? 2 : undefined}><h2 tabIndex={-1}>{chosen ? `${role === "sponsor" ? "You chose" : "The sponsor chose"} ${participantName(review, chosen.id)}.` : mine ? `Which ${one} wins?` : `The sponsor compares ${lower(count(entries.length, one, many))}.`}</h2>
            <p>{chosen ? `“${chosen.reason}”` : terms.selection.rules || wins(terms)}</p>
            {picture && entries.length > 1 && <Switch label="How to look at them" value={view} options={VIEWS.filter(([each]) => each !== "use" || plan)} onChange={setView} />}
            {can && left > 0 && <p className="judging-keys"><span><kbd className="key">Y</kbd> meets it</span><span><kbd className="key">N</kbd> does not</span><span><kbd className="key">↑</kbd><kbd className="key">→</kbd> move</span></p>}
            {chosen && mine && <Button onClick={() => props.open("objections", null)}>What happens now</Button>}</td>
          {over ? <td className="judging-over" colSpan={entries.length}><Wipe entries={entries} name={name} /></td> : heads}
        </tr>{over && <tr>{heads}</tr>}</thead>
        <tbody>
          {terms.criteria.map((need, row) => <tr key={need.id} onMouseEnter={() => onThread(need.id)} onMouseLeave={() => onThread(null)}>
            <th scope="row"><p>{need.description}</p>{(need.method !== PERSON || !mine) && <small>{need.method === PERSON ? "The sponsor decides" : how(need)}</small>}</th>
            {entries.map((item, column) => { const key = `${item.id}/${need.id}`, status = state(item, need.id), closed = status === "passed" || status === "failed", judge = need.method === PERSON && !closed && can; return (
              <td key={item.id} data-dim={(winner && winner !== item.id) || undefined}>{judge
                ? <div className="yesno" data-cell={`${row},${column}`} data-mark={key} role="group" aria-label={`${name(item)}: ${need.description}`}>{([["passed", "Yes"], ["failed", "No"]] as const).map(([value, label]) => <button key={value} type="button" data-verdict={value} aria-pressed={marks[key] === value} onClick={() => setMarks(from => ({ ...from, [key]: value }))}><Mark status={value} />{label}</button>)}</div>
                : <span className="holds" data-status={status}><Mark status={closed ? status : "waiting"} />{status === "passed" ? "Meets it" : status === "failed" ? "Does not" : "Open"}</span>}</td>
            ); })}
          </tr>)}
          {(mine || entries.some(item => terms.criteria.some(need => saidBy(props, item.id, need.id)))) && <tr className="judging-why"><th scope="row"><p>Why?</p><small>{can ? "They read it, and you cannot change it later." : "The participant reads it."}</small></th>
            {entries.map((item, column) => <td key={item.id} data-why={column} data-dim={(winner && winner !== item.id) || undefined}><Why props={props} item={item} name={name(item)} open={openOf(item).map(each => each.id)} marks={marks} can={can} /></td>)}</tr>}
          {can && <tr className="judging-choose"><th scope="row"><p>{eligible.length ? `Choose the ${entries.length === 2 ? "better" : "best"} one` : "The winner"}</p><small>{eligible.length ? "You choose once." : "You can choose when one of them meets every requirement."}</small></th>
            {entries.map(item => <td key={item.id}>{item.eligibility === "eligible" ? <Button look="main" onClick={() => { setTray(item.id); setReason(""); setTried(false); }}>Choose this one</Button> : <small>{item.eligibility === "ineligible" ? "It cannot win." : ""}</small>}</td>)}</tr>}
        </tbody>
      </table></div>
      {picture && <section className="explained" aria-label="What they say about it"><h3>What they say about it</h3>{entries.map(item => document(`${item.id}/explanation.md`) ? <Delivered key={item.id} id={item.id} name="explanation.md" /> : <p key={item.id} />)}</section>}
      <Tray open={tray !== null} onClose={() => setTray(null)} title={`${tray ? participantName(review, tray) : ""} gets ${terms.reward.display}?`} place="middle">
        <form className="crown" data-picture={picture || undefined} onSubmit={choose}>{picture && tray && <Design id={tray} alt="The design you are choosing" />}<div><p className="tray-text">You choose once. The others can object until {date(ends(terms, "challenge"))}. After that the money goes to the winner.</p>
          <Reason label={`Why this ${one}?`} value={reason} onChange={setReason} tried={tried} hint="Everybody who took part reads it." /><div className="tray-actions"><Button type="submit" look="main">Choose {tray ? participantName(review, tray) : ""}</Button><Button onClick={() => setTray(null)}>Not yet</Button></div></div></form>
      </Tray>
    </>
  );
}

/** One reason for one work. It can be written when every open requirement has an answer. */
function Why({ props, item, name, open, marks, can }: { props: StageProps; item: CandidateView; name: string; open: string[]; marks: Record<string, Verdict>; can: boolean }) {
  const store = useStore(), [text, setText] = useState(""), [tried, setTried] = useState(false), left = open.filter(each => !marks[`${item.id}/${each}`]).length;
  if (!open.length || !can) {
    const said = [...new Set(props.terms.criteria.flatMap(need => store.judged[`${item.id}/${need.id}`]?.reason ?? saidBy(props, item.id, need.id) ?? []))];
    return said.length ? <div className="said">{said.map(each => <p key={each}>“{each}”</p>)}</div> : <small>Nothing written yet.</small>;
  }
  if (left) return <small>{left === open.length ? `${left} to answer` : `${left} more to answer`}</small>;
  function save(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (short(text)) return;
    set({ judged: { ...store.judged, ...Object.fromEntries(open.map(each => [`${item.id}/${each}`, { outcome: marks[`${item.id}/${each}`], reason: text.trim() }])) } });
    props.say(`Your answer about ${name} is saved.`, true);
  }
  return <form onSubmit={save} onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save(event); }}><Reason label={`Why, for ${name}`} hide rows={3} value={text} onChange={setText} tried={tried} /><Button type="submit" look="main">Save</Button></form>;
}

/** Two designs in the same place. The divider shows more of one or of the other. */
function Wipe({ entries, name }: { entries: CandidateView[]; name: (item: CandidateView) => string }) {
  const [pair, setPair] = useState([entries[0].id, entries[1].id]), [at, setAt] = useState(50);
  const pick = (side: 0 | 1) => <select aria-label={side ? "On the right" : "On the left"} value={pair[side]} onChange={event => setPair(side ? [pair[0], event.target.value] : [event.target.value, pair[1]])}>{entries.map(item => <option key={item.id} value={item.id} disabled={pair[1 - side] === item.id}>{name(item)}</option>)}</select>;
  return <figure className="wipe"><div className="wipe-frame" style={{ "--at": `${at}%` } as CSSProperties}><Design id={pair[0]} alt="" /><div><Design id={pair[1]} alt="" /></div><i aria-hidden="true" /><input type="range" min={0} max={100} value={at} aria-label={`How much of ${name(entries.find(item => item.id === pair[0])!)} is shown`} onChange={event => setAt(Number(event.target.value))} /></div><figcaption>{pick(0)}<span>Move the line over them</span>{pick(1)}</figcaption></figure>;
}

/** The design where it will be used: on the sponsor’s own plan, and as small as it will be printed. It can be moved on the plan. */
const spot = { x: .0417, y: .3417, w: .122 }, movers = new Set<() => void>();
function InUse({ plan, design, name }: { plan: string; design: string; name: string }) {
  const [, redraw] = useState(0), frame = useRef<HTMLDivElement>(null);
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || !frame.current) return;
    const box = frame.current.getBoundingClientRect(); spot.x = Math.max(0, Math.min(1 - spot.w, (event.clientX - box.left) / box.width - spot.w / 2)); spot.y = Math.max(0, Math.min(.68, (event.clientY - box.top) / box.height - .18)); movers.forEach(each => each());
  };
  const keep = (node: HTMLDivElement | null) => { frame.current = node; if (!node) return; const tell = () => redraw(value => value + 1); movers.add(tell); return () => { movers.delete(tell); }; };
  // eslint-disable-next-line @next/next/no-img-element -- recorded files of this local page
  return <div className="in-use"><div ref={keep} className="in-use-plan"><img src={plan} alt="The seat plan of the sponsor" /><button type="button" style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, width: `${spot.w * 100}%` }} aria-label={`${name} on the plan. Drag it, and all of them move.`} onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={move}><Design id={design} alt="" /></button></div><p><Design id={design} small alt="" />Five millimetres, as on a ticket</p></div>;
}

function Automatic({ id, terms, person }: StageProps) {
  const review = person.reviews[id], standings = review?.standings ?? [], winner = review?.resolution?.winner ?? review?.current?.winner;
  const high = Math.max(...standings.map(item => item.result)), best = standings[0], share = (value: number) => `${Math.max(0, value / high * 100)}%`;
  const who = (item: typeof standings[number]) => item.own ? "You" : item.id ? participantName(review, item.id) : "Another participant";
  return (
    <>
      <Head title="Nobody has to choose here">{wins(terms)} The checks decide, and nobody can prefer one of them.</Head>
      {standings.length > 0 ? <ol className="ranking">{standings.map((item, index) => <li key={item.id ?? index} data-best={index === 0 || undefined}><strong>{who(item)}</strong><span className="ranking-line" aria-hidden="true"><i style={{ width: share(Math.min(item.result, best.result)) }} />{index > 0 && <em style={{ width: share(Math.abs(item.result - best.result)) }} />}</span><b>{item.result.toLocaleString("en-GB")}</b><small>{index === 0 ? "leads" : `${((item.result / best.result - 1) * 100).toFixed(1)} % ${terms.selection.method === "best-measured" && terms.selection.direction === "min" ? "longer" : "behind"}`}</small></li>)}</ol>
        : winner ? <p className="settled"><Mark status="passed" />{winner === review.ownSubmission ? "You were" : `${participantName(review, winner)} was`} the first to meet every requirement.</p> : <p className="nothing">Nobody meets every requirement yet.</p>}
    </>
  );
}
