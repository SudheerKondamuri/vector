import { useMemo, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type UIEvent } from "react";
import { readableKind } from "@/lib/app-data/aside";
import { vectorApi } from "@/lib/app-data/client";
import { PERSON } from "@/lib/app-data/course";
import { headlineOf, historyOf, leaderOf, whoIs, writtenOf, type Written } from "@/lib/app-data/decide";
import { endOf, how, mayJudge, signOf, wins } from "@/lib/app-data/judge";
import { isPicture } from "@/lib/app-data/pictures";
import type { CandidateView, CriterionOutcomeView, ReviewView } from "@/lib/app-data/types";
import { artifactUrl, materialUrl } from "@/lib/app-data/work";
import { count, day, lower, noun, size } from "@/lib/app-data/words";
import { useChanges } from "../../facts";
import { Link } from "../../route";
import { When } from "../../ui/contract";
import { isPacked } from "../../ui/files";
import { Button, Choose, Pick, Switch, Tray } from "../../ui/kit";
import { bestOf } from "../../ui/preview";
import { Change, Failed, FileSheet, Loading, Picture } from "../../ui/sheet";
import { Head, Mark, Problem, Reason, short, useAct, type StageProps } from "./shared";

type View = "side" | "over" | "use";
type Verdict = "passed" | "failed";
type Show = "all" | "open" | "able";
/** More works than this do not fit next to each other, so the table shows them in turns. */
const MOST = 4;
/** Texts are shown without a choice between formatted and plain. */
const asIs = (text: string) => text;
const SILENT = "The sponsor did not decide in time. By the agreement that counts as met.";

/** What counts now for one requirement of one delivery, in a word or two. */
const word = (outcome: CriterionOutcomeView | undefined) => ({ passed: "Meets it", failed: "Does not", "pending-human-review": "Open", "re-executing": "Checked again", "not-evaluated": "Being checked", "execution-error": "No result yet", unresolved: "No result", inconclusive: "Unclear" } as Record<string, string>)[outcome?.status ?? "not-evaluated"];

/** All works on one table: the works in columns, the requirements in rows, and in every cell whether it holds. */
export function Decision(props: StageProps) {
  const { task, review, role, phase, open, onThread } = props, people = task.selection.method === "sponsor-choice" || task.criteria.some(item => item.method === PERSON), entries = review?.candidates ?? [];
  if (!people) return <><Automatic {...props} /><History review={review} /></>;
  if (!review || !entries.length) {
    const over = role && review && !["submission", "sponsor-review"].includes(review.stage);
    return <Head title={over ? "There was nothing to decide" : phase === "open" ? "There is nothing to decide yet" : "The decision is not shown to everybody"}>{over ? "Nobody delivered anything." : phase === "open" || role ? task.selection.rules || wins(task) : "Only the sponsor, the reviewers and everybody who delivered see it."}</Head>;
  }
  return <><Table key={review.role} {...props} review={review} open={open} onThread={onThread} /><History review={review} /></>;
}

function Table(props: StageProps & { review: ReviewView }) {
  const { id, task, review, entry, onThread, open, say } = props, all = review.candidates, viewer = review.role, { busy, error, act, forgive } = useAct(id, say), [one, many] = noun(task.deliverables);
  const [view, setView] = useState<View>("side"), [marks, setMarks] = useState<Record<string, Verdict>>({}), [tray, setTray] = useState<string | null>(null), [reason, setReason] = useState(""), [tried, setTried] = useState(false), table = useRef<HTMLTableElement>(null), follows = useRef(false);
  const mayAnswer = (item: CandidateView, criterion: string) => mayJudge(review, item.outcomes.find(each => each.criterion === criterion));
  const openOf = (item: CandidateView) => task.criteria.filter(each => mayAnswer(item, each.id)), waits = (item: CandidateView) => item.outcomes.some(each => each.status === "pending-human-review" && mayJudge(review, each));
  // Few works stand next to each other. Many come in turns, and the ones that can still win can be asked for alone.
  const [show, setShow] = useState<Show>("all"), wanted = show === "open" ? all.filter(waits) : show === "able" ? all.filter(item => item.eligibility !== "ineligible") : all, from = wanted.length ? wanted : all, start = Math.max(0, from.findIndex(item => item.id === entry)), [first, setFirst] = useState(() => Math.floor(start / MOST) * MOST), at = Math.min(first, Math.max(0, Math.ceil(from.length / MOST) - 1) * MOST), entries = all.length > MOST ? from.slice(at, at + MOST) : all;
  const files = task.deliverables, best = bestOf(review.deliveries[all[0].id] ?? files.map(({ name, format }) => ({ name, format, sizeBytes: 0, change: null })))?.name ?? files[0].name, [chosenFile, setFile] = useState<string | null>(null), file = files.find(item => item.name === chosenFile) ?? files.find(item => item.name === best) ?? files[0], picture = isPicture(file.name);
  const plan = useMemo(() => picture ? (task.materials ?? []).find(item => !item.repository && isPicture(item.name)) ?? null : null, [picture, task.materials]), views = ([["side", entries.length > 1 ? "Side by side" : "On its own"], ["over", "One over the other"], ["use", "In use"]] as const).filter(([each]) => each === "side" || (each === "use" ? plan : entries.length > 1)), over = picture && view === "over" && entries.length > 1;
  const leader = leaderOf(review), standing = Boolean(review.resolution || (review.nomination && !review.nomination.superseded)), winner = standing || !["submission", "sponsor-review"].includes(review.stage) ? leader : null, written = useMemo(() => new Map(all.map(item => [item.id, writtenOf(review, item.id)])), [all, review]);
  const rest = viewer === "participant" && leader && leader !== review.ownSubmission ? review.leading : null, choosing = review.choosing && review.actions.finalize, choice = task.selection.method === "sponsor-choice", early = review.stage === "submission", can = review.actions.nominate || choosing, able = all.filter(item => item.eligibility === "eligible"), soon = viewer === "sponsor" && choice && early && !review.nomination;
  const last = review.audit?.decisions.find(item => item.kind === "resolution")?.reason, head = headlineOf(review, task, last), left = all.reduce((sum, item) => sum + openOf(item).filter(each => item.outcomes.some(found => found.criterion === each.id && found.status === "pending-human-review") && !marks[`${item.id}/${each.id}`]).length, 0), answers = all.some(waits), columns = entries.length + Number(Boolean(rest));
  const name = (item: CandidateView) => item.id === review.ownSubmission ? "Yours" : whoIs(review, item.id), dim = (item: CandidateView) => (winner && winner !== item.id && item.id !== review.ownSubmission) || undefined;
  // One reason for everything stands under the table's columns. Different reasons stand next to the requirement that each is about.
  const several = [...written.values()].some(list => new Set(list.map(item => item.text)).size > 1) || new Set(rest?.decisions.map(item => item.reason)).size > 1, told = several ? Boolean(rest?.chosen) : entries.some(item => written.get(item.id)?.length) || Boolean(rest);
  const said = (item: CandidateView, criterion: string) => several ? written.get(item.id)!.filter(each => each.criterion === criterion).map(each => <p key={each.by} className="cell-why">“{each.text}”{each.by === "reviewer" && viewer !== "reviewer" && <small> A reviewer wrote this.</small>}</p>) : null;

  function keys(event: KeyboardEvent<HTMLTableElement>) {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-cell]");
    if (!cell || (event.target as HTMLElement).tagName === "TEXTAREA" || event.metaKey || event.ctrlKey || event.altKey) return;
    const [row, column] = cell.dataset.cell!.split(",").map(Number), step = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[event.key];
    if (step) {
      event.preventDefault(); event.stopPropagation();
      for (let r = row + step[0], c = column + step[1]; r >= 0 && c >= 0 && r < task.criteria.length && c < entries.length; r += step[0], c += step[1]) { const next = table.current?.querySelector<HTMLElement>(`[data-cell="${r},${c}"] button`); if (next) { next.focus(); return; } }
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
  async function save(item: CandidateView, text: string) {
    const answered = openOf(item).filter(each => marks[`${item.id}/${each.id}`]), send = review.actions.assessIndependently ? vectorApi.recordReviewerAssessment : vectorApi.recordSponsorAssessment;
    // One after the other: if one of them does not work, the ones before it are recorded, and the table shows that.
    const done = await act(item.id, async () => { for (const each of answered) await send(id, { submissionId: item.id, criterion: each.id, outcome: marks[`${item.id}/${each.id}`], reason: text.trim() }); }, `Your ${answered.length === 1 ? "answer" : "answers"} about ${whoIs(review, item.id)} ${answered.length === 1 ? "is" : "are"} saved.`, true);
    if (done) setMarks(from => Object.fromEntries(Object.entries(from).filter(([key]) => !key.startsWith(`${item.id}/`))));
    return done;
  }
  function choose(event: FormEvent) {
    event.preventDefault(); setTried(true);
    if (short(reason) || !tray) return;
    void act("choose", () => review.actions.nominate ? vectorApi.nominateWinner(id, { submissionId: tray, reason: reason.trim() }) : vectorApi.finalizeResolution(id, { selection: tray, reason: reason.trim() }), `You chose ${whoIs(review, tray)}.`, true).then(done => { if (done) setTray(null); });
  }
  const at0 = (item: CandidateView) => ({ url: artifactUrl(item.id, file.name), name: file.name, format: file.format, sizeBytes: review.deliveries[item.id]?.find(each => each.name === file.name)?.sizeBytes ?? 0 });
  const [spot, setSpot] = useState<Spot>({ x: .42, y: .3, w: .16 });
  const heads = <>
    {entries.map(item => <th key={item.id} scope="col" data-lit={winner === item.id || undefined} data-dim={dim(item)} data-asked={entry === item.id || undefined}>
      {over ? null : picture ? view === "use" && plan ? <InUse plan={{ url: materialUrl(id, plan.id), name: plan.name, sizeBytes: plan.sizeBytes }} design={at0(item)} name={name(item)} spot={spot} onMove={setSpot} /> : <div className="print" data-fly={`work@${item.id}`}><Picture file={at0(item)} alt={`${file.name} by ${name(item)}`} /></div>
        : <Paper taskId={id} item={item} file={at0(item)} label={`The ${one} by ${name(item)}`} onScroll={together} />}
      <span className="judging-name">{name(item)}{winner === item.id && <em>{review.resolution ? "won" : standing || !choice ? "wins" : "ahead"}</em>}<Link className="inline" to={`/agreements/${id}/checks?entry=${item.id}`} move="none">All of it</Link></span>
    </th>)}
    {rest && <th scope="col" data-lit data-unseen><div className="table-text sheet"><p className="sheet-note">Participants do not see each other’s files, and nobody is named. What people wrote about this {one} is here, because you may object to it.</p></div><span className="judging-name">Another one<em>{review.resolution ? "won" : "ahead"}</em></span></th>}
  </>;
  const others = files.filter(item => picture && readableKind(item.name, item.format) === "document");
  return (
    <>
      {all.length > MOST && <div className="turns"><p>{at + 1}–{at + entries.length} of {count(from.length, one, many)}</p>
        <Button disabled={at === 0} onClick={() => setFirst(at - MOST)}>Before</Button><Button disabled={at + MOST >= from.length} onClick={() => setFirst(at + MOST)}>Next</Button>
        <Choose label="Which ones" value={show} options={[["all", "All"], ...(answers ? [["open", "Waiting for you"] as const] : []), ["able", "Can still win"]]} onChange={next => { setShow(next); setFirst(0); }} /></div>}
      <div className="table-box"><table ref={table} className="judging" data-view={view} data-count={columns} style={{ "--count": columns } as CSSProperties} onKeyDown={keys}>
        <thead><tr>
          <td className="judging-say" rowSpan={over ? 2 : undefined}><h2 tabIndex={-1}>{head.title}</h2>{head.said && <p className="typed">“{head.said}”</p>}{head.text && <p>{head.text}</p>}
            {files.length > 1 && !picture && <p>Shown: <Pick label="Which file" value={file.name} options={Object.fromEntries(files.map(item => [item.name, item.name]))} onChange={setFile} /></p>}
            {picture && views.length > 1 && <Switch label="How to look at them" value={view} options={views} onChange={setView} />}
            {left > 0 && <p className="judging-keys"><span><kbd className="key">Y</kbd> meets it</span><span><kbd className="key">N</kbd> does not</span><span><kbd className="key">↑</kbd><kbd className="key">→</kbd> move</span></p>}
            {standing && !review.resolution && viewer === "sponsor" && <Button onClick={() => open("objections")}>What happens now</Button>}
            {viewer === "participant" && review.actions.challenge && <Button onClick={() => open("objections")}>Object to a result</Button>}</td>
          {over ? <td className="judging-over" colSpan={columns}><Wipe entries={entries} name={name} file={at0} /></td> : heads}
        </tr>{over && <tr>{heads}</tr>}</thead>
        <tbody>
          {task.criteria.map((need, row) => <tr key={need.id} onMouseEnter={() => onThread(need.id)} onMouseLeave={() => onThread(null)}>
            <th scope="row"><p>{need.description}</p>{(need.method !== PERSON || !answers) && <small>{need.method === PERSON ? "The sponsor decides" : how(need)}</small>}</th>
            {entries.map((item, column) => { const key = `${item.id}/${need.id}`, outcome = item.outcomes.find(each => each.criterion === need.id), status = outcome?.status ?? "not-evaluated"; return (
              <td key={item.id}>{mayAnswer(item, need.id)
                ? <><div className="yesno" data-cell={`${row},${column}`} data-mark={key} role="group" aria-label={`${name(item)}: ${need.description}`}>{([["passed", "Yes"], ["failed", "No"]] as const).map(([value, label]) => <button key={value} type="button" data-verdict={value} aria-pressed={marks[key] === value} onClick={() => setMarks(from => ({ ...from, [key]: value }))}><Mark status={value} />{label}</button>)}</div>{outcome?.source === "silence" && <small>Counts as met: the sponsor did not decide.</small>}</>
                : <span className="holds" data-status={status}><Mark status={signOf(status)} />{word(outcome)}{task.selection.metric === need.id && outcome?.metric !== undefined && <b>{outcome.metric.toLocaleString("en-GB", { maximumFractionDigits: 6 })}</b>}</span>}{said(item, need.id)}</td>
            ); })}
            {rest && <td><span className="holds" data-status="passed"><Mark status="passed" />Meets it</span>{several && rest.decisions.filter(item => item.criterion === need.id).map(item => <p key={item.criterion} className="cell-why">{item.by === "silence" ? SILENT : item.reason && `“${item.reason}”`}</p>)}</td>}
          </tr>)}
          {(answers || told || all.some(item => openOf(item).length)) && <tr className="judging-why"><th scope="row"><p>Why?</p><small>{answers ? "They read it, and you cannot change it later." : viewer === "participant" ? "In the words of whoever decided." : "The participant reads it."}</small></th>
            {entries.map((item, column) => <td key={item.id} data-why={column}><Why name={whoIs(review, item.id)} open={openOf(item).map(each => each.id)} marks={openOf(item).filter(each => marks[`${item.id}/${each.id}`]).length} written={several ? [] : written.get(item.id) ?? []} viewer={viewer} busy={busy === item.id} error={busy === null && error && tray === null ? error : null} onSave={text => save(item, text)} /></td>)}
            {rest && <td><div className="said">{[...new Set([...(rest.chosen ? [`Chosen by ${rest.chosen.by === "sponsor" ? "the sponsor" : "a reviewer"}: “${rest.chosen.reason}”`] : []), ...(several ? [] : rest.decisions.map(item => item.by === "silence" ? SILENT : item.reason ? `“${item.reason}”` : ""))])].filter(Boolean).map(each => <p key={each}>{each}</p>)}</div></td>}</tr>}
          {(can || soon) && <tr className="judging-choose"><th scope="row"><p>{able.length ? all.length === 1 ? "The winner" : `Choose the ${all.length === 2 ? "better" : "best"} one` : "The winner"}</p><small>{soon ? `You choose when nobody can deliver any more, from ${day(endOf(review, "submission")!)}.` : able.length ? choosing ? "You choose once, and that makes the outcome final." : "You choose once." : "You can choose when one of them meets every requirement."}</small></th>
            {entries.map(item => <td key={item.id}>{item.eligibility === "eligible" && can ? <Button look="main" onClick={() => { forgive(); setTray(item.id); setReason(""); setTried(false); }}>Choose this one</Button> : <small>{item.eligibility === "ineligible" ? "It cannot win." : ""}</small>}</td>)}</tr>}
        </tbody>
      </table></div>
      {others.map(other => <section key={other.name} className="explained" style={{ "--count": columns } as CSSProperties} aria-label={other.name}><h3>What they say about it</h3>{entries.map(item => { const sent = review.deliveries[item.id]?.find(each => each.name === other.name); return <div key={item.id}>{sent && <FileSheet file={{ url: artifactUrl(item.id, other.name), name: other.name, format: other.format, sizeBytes: sent.sizeBytes }} mark={asIs} />}</div>; })}</section>)}
      <Tray open={tray !== null} onClose={() => setTray(null)} title={`${tray ? whoIs(review, tray) : ""} gets ${task.reward.display}?`} place="middle">
        <form className="crown" data-picture={picture || undefined} onSubmit={choose}>{picture && tray && <Picture file={at0(all.find(item => item.id === tray)!)} alt="What you are choosing" />}<div><p className="tray-text">{choosing ? "You choose once. That makes the outcome final, and the money can go to the winner as soon as it is signed." : `You choose once. The others can object until ${day(endOf(review, "challenge")!)}. After that the money goes to the winner.`}</p>
          <Reason label={`Why this ${one}?`} value={reason} onChange={setReason} tried={tried} hint="Everybody who took part reads it." /><Problem text={error} /><div className="tray-actions"><Button type="submit" look="main" busy={busy !== null}>Choose {tray ? whoIs(review, tray) : ""}</Button><Button onClick={() => setTray(null)}>Not yet</Button></div></div></form>
      </Tray>
    </>
  );
}

/** What somebody delivered, in a column: a text or a table as a page, the first changes of a project, or only the name of a file that cannot be shown. */
function Paper({ taskId, item, file, label, onScroll }: { taskId: string; item: CandidateView; file: { url: string; name: string; sizeBytes: number; format: string }; label: string; onScroll: (event: UIEvent<HTMLDivElement>) => void }) {
  const project = file.format === "change-set", { data, error, again } = useChanges(project ? item.id : null, file.name), first = data?.files.slice(0, 4) ?? [];
  return (
    <div className="table-text sheet" data-code={project || undefined} tabIndex={0} role="region" aria-label={label} onScroll={onScroll}>
      {!project ? isPacked(file.name) ? <p className="sheet-note"><strong>{file.name}</strong>, {size(file.sizeBytes)}. This kind of file cannot be shown here. <a className="inline" href={file.url} download={file.name}>Download it</a> to open it.</p> : <FileSheet file={file} mark={asIs} />
        : !data ? error ? <Failed error={error} again={again} /> : <Loading lines={7} /> : !first.length ? <p className="sheet-note">Nothing in the project is different.</p>
          : <>{first.map(each => <section key={each.path}><h3>{each.path}</h3><Change path={each.path} before={each.before && { url: materialUrl(taskId, data.repositoryId, each.path), sizeBytes: each.before.sizeBytes, mode: each.before.mode }} after={each.after && { url: artifactUrl(item.id, file.name, { path: each.path }), sizeBytes: each.after.sizeBytes, mode: each.after.mode }} /></section>)}{data.files.length > first.length && <p className="sheet-note">{count(data.files.length - first.length, "more file is", "more files are")} changed.</p>}</>}
    </div>
  );
}

/** One reason for the answers about one work. It can be written as soon as one requirement has an answer. */
function Why({ name, open, marks, written, viewer, busy, error, onSave }: { name: string; open: string[]; marks: number; written: Written[]; viewer: ReviewView["role"]; busy: boolean; error: string | null; onSave: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState(""), [tried, setTried] = useState(false), left = open.length - marks, said = [...new Set(written.map(item => item.text))];
  const save = (event: FormEvent) => { event.preventDefault(); setTried(true); if (!short(text)) void onSave(text).then(done => { if (done) { setText(""); setTried(false); } }); };
  return (
    <>
      {said.length > 0 && <div className="said">{said.map(each => { const by = written.filter(item => item.text === each); return <p key={each}>“{each}”{by[0].by === "reviewer" && viewer !== "reviewer" && <small> A reviewer wrote this.</small>}</p>; })}</div>}
      {!open.length ? null : !marks ? <small>{left} to answer</small>
        : <form onSubmit={save} onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) save(event); }}><Reason label={`Why, for ${name}`} hide rows={3} value={text} onChange={setText} tried={tried} hint={left ? `${left} more to answer. You can also save this one alone.` : marks > 1 ? "It stands next to each of your answers." : undefined} /><Problem text={error} /><Button type="submit" look="main" busy={busy}>Save</Button></form>}
    </>
  );
}

type At = { url: string; name: string; sizeBytes: number };
/** Two pictures in the same place. The divider shows more of one or of the other. */
function Wipe({ entries, name, file }: { entries: CandidateView[]; name: (item: CandidateView) => string; file: (item: CandidateView) => At }) {
  const [pair, setPair] = useState([entries[0].id, entries[1].id]), [at, setAt] = useState(50), [left, right] = pair.map((id, side) => entries.find(item => item.id === id) ?? entries[side]);
  const pick = (side: 0 | 1) => <select aria-label={side ? "On the right" : "On the left"} value={(side ? right : left).id} onChange={event => setPair(side ? [left.id, event.target.value] : [event.target.value, right.id])}>{entries.map(item => <option key={item.id} value={item.id} disabled={(side ? left : right).id === item.id}>{name(item)}</option>)}</select>;
  return <figure className="wipe"><div className="wipe-frame" style={{ "--at": `${at}%` } as CSSProperties}><Picture file={file(left)} alt="" /><div><Picture file={file(right)} alt="" /></div><i aria-hidden="true" /><input type="range" min={0} max={100} value={at} aria-label={`How much of ${name(left)} is shown`} onChange={event => setAt(Number(event.target.value))} /></div><figcaption>{pick(0)}<span>Move the line over them</span>{pick(1)}</figcaption></figure>;
}

interface Spot { x: number; y: number; w: number }
/** A design where it could be used: on a picture that the sponsor attached, and as small as it may be printed. Moving one moves all of them, so they stay comparable. */
function InUse({ plan, design, name, spot, onMove }: { plan: At; design: At; name: string; spot: Spot; onMove: (spot: Spot) => void }) {
  const frame = useRef<HTMLDivElement>(null), held = useRef({ x: 0, y: 0 }), keep = (value: Spot): Spot => ({ w: Math.max(.04, Math.min(.6, value.w)), x: Math.max(0, Math.min(1 - value.w, value.x)), y: Math.max(0, Math.min(.92, value.y)) });
  const grab = (event: PointerEvent<HTMLButtonElement>) => { const box = event.currentTarget.getBoundingClientRect(); held.current = { x: event.clientX - box.left, y: event.clientY - box.top }; event.currentTarget.setPointerCapture(event.pointerId); };
  const move = (event: PointerEvent<HTMLButtonElement>) => { if (!event.currentTarget.hasPointerCapture(event.pointerId) || !frame.current) return; const box = frame.current.getBoundingClientRect(); onMove(keep({ ...spot, x: (event.clientX - box.left - held.current.x) / box.width, y: (event.clientY - box.top - held.current.y) / box.height })); };
  const nudge = (event: KeyboardEvent<HTMLButtonElement>) => { const step = ({ ArrowUp: [0, -.02], ArrowDown: [0, .02], ArrowLeft: [-.02, 0], ArrowRight: [.02, 0] } as Record<string, [number, number]>)[event.key], grow = { "+": 1.12, "=": 1.12, "-": 1 / 1.12 }[event.key]; if (!step && !grow) return; event.preventDefault(); onMove(keep(step ? { ...spot, x: spot.x + step[0], y: spot.y + step[1] } : { ...spot, w: spot.w * grow! })); };
  return (
    <div className="in-use"><div ref={frame} className="in-use-plan"><Picture file={plan} alt={`${plan.name}, from the sponsor`} /><button type="button" style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%`, width: `${spot.w * 100}%` }} aria-label={`${name} on ${plan.name}. Drag it or use the arrow keys, and all of them move.`} onPointerDown={grab} onPointerMove={move} onKeyDown={nudge}><Picture file={design} alt="" /></button></div>
      <div className="in-use-small"><Picture file={design} small alt="" /><span>Very small</span></div><label className="in-use-size"><span className="sr">Size on {plan.name}, for all of them</span><input type="range" min={4} max={60} value={spot.w * 100} onChange={event => onMove(keep({ ...spot, w: Number(event.target.value) / 100 }))} /></label></div>
  );
}

/** Where the rules decide: the measured results in their order, or who was first. */
function Automatic({ task, review, role, phase }: StageProps) {
  const standings = review?.standings ?? [], [all, setAll] = useState(false), leader = review ? leaderOf(review) : null, delivered = review?.candidates.length ?? 0, high = Math.max(...standings.map(item => Math.abs(item.result)), 1e-9), best = standings[0], share = (value: number) => `${Math.max(0, Math.abs(value) / high * 100)}%`, [one] = noun(task.deliverables);
  const who = (item: typeof standings[number]) => item.own ? "You" : item.id ? whoIs(review!, item.id) : "Another participant", worse = task.selection.direction === "min" ? "higher" : "lower", shown = all ? standings : standings.slice(0, 12), hidden = role === "participant" && review && !standings.length && task.selection.method === "best-measured" && ["submission", "sponsor-review"].includes(review.stage);
  return (
    <>
      <Head title="Nobody has to choose here">{wins(task)} The checks decide, and nobody can prefer one of them.</Head>
      {standings.length > 0 ? <><ol className="ranking">{shown.map((item, index) => <li key={item.id ?? index} data-best={index === 0 || undefined}><strong>{who(item)}</strong><span className="ranking-line" aria-hidden="true"><i style={{ width: share(Math.min(Math.abs(item.result), Math.abs(best.result))) }} />{index > 0 && <em style={{ width: share(Math.abs(item.result) - Math.abs(best.result)) }} />}</span><b>{item.result.toLocaleString("en-GB", { maximumFractionDigits: 6 })}</b><small>{index === 0 ? review?.resolution ? "wins" : "leads" : best.result ? `${Math.abs((item.result / best.result - 1) * 100).toFixed(1)} % ${worse}` : `${(Math.abs(item.result - best.result)).toLocaleString("en-GB")} ${worse}`}</small></li>)}</ol>{standings.length > shown.length && <p className="take"><button type="button" className="inline" onClick={() => setAll(true)}>Show all {standings.length}</button></p>}</>
        : hidden ? <p className="nothing">The results of the others are shown when nobody can deliver any more. Yours stands with its checks.</p>
        : leader ? <p className="settled"><Mark status="passed" />{leader === review!.ownSubmission ? "You were" : `${whoIs(review!, leader)} was`} the first to meet every requirement.</p>
        : <p className="nothing">{delivered ? review?.resolution || !["submission", "sponsor-review"].includes(review!.stage) ? "Nobody meets every requirement." : `No ${one} meets every requirement yet.` : phase === "open" || !role ? "Nobody has delivered yet." : "Nobody delivered anything."}</p>}
    </>
  );
}

/** Everything that people decided, in its order. It opens on request, because the page above already says how things stand. */
function History({ review }: { review: ReviewView | null }): ReactNode {
  const steps = useMemo(() => review ? historyOf(review) : [], [review]);
  if (!steps.length) return null;
  return <details className="history"><summary>Everything that was decided, {lower(count(steps.length, "entry", "entries"))}</summary><ol>{steps.map((step, index) => <li key={index}><When iso={step.at} /><div><strong>{step.title}</strong>{step.text && <p>{step.text}</p>}{step.reason && <p className="typed">“{step.reason}”</p>}</div></li>)}</ol></details>;
}
