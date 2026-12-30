import { useContext, useState } from "react";
import type { Keeper, Sheet } from "@/lib/app-data/keeper";
import type { AgreementDraft, DeliverableFormat, SponsoredTaskDetail } from "@/lib/app-data/types";
import { count, list, lower, size } from "@/lib/app-data/words";
import { AGAIN, canHide, free, HOLDS, KINDS, kindOf, lengths, MORE_TIME, PAUSES, renamed, trimmed, TRIES, WAYS, withMode, type Able } from "@/lib/app-data/writing";
import { Link } from "../../route";
import { Code } from "../../ui/code";
import { SourceNote } from "../../ui/files";
import { Button, Frozen, Pick, Tray } from "../../ui/kit";
import { addFiles, addProject, dropFile, dropProject, giveTo, PROJECT, type Origin } from "./files";
import { Drop, Figure, FileName, FromDisk, goTo, Grow, More, Moment, Setting, Word } from "./fields";

/** What every section of the paper gets. */
export interface Part {
  sheet: Sheet; keeper: Keeper; checks: Able[]; environments: string[]; /** Why nobody knows which checks are possible. */ lost?: { error: unknown; again: () => Promise<void> };
  /** Opens the choice of a project, and what was not taken along from the one that is there. */ project: { choose: () => void; choosing: boolean; left: string[] };
}
type Terms = NonNullable<AgreementDraft["participation"]>;
export const soon = (field: string) => window.setTimeout(() => goTo(field), 30);

/** The files to deliver, each with its kind. The kind follows from the name until somebody says something else. */
function Deliver({ sheet: { draft }, keeper }: Part) {
  const still = useContext(Frozen), { deliverables = [] } = draft, [adding, setAdding] = useState(false), rows = [...deliverables, ...(adding || !deliverables.length ? [null] : [])], names = deliverables.map(item => item.name), project = deliverables.some(item => item.format === "change-set");
  const add = (name: string, format: DeliverableFormat = kindOf(name)) => { keeper.change(from => ({ ...from, deliverables: [...from.deliverables ?? [], { name, format }] })); setAdding(false); };
  const drop = (at: number) => { keeper.change(from => ({ ...from, deliverables: (from.deliverables ?? []).filter((_, index) => index !== at) })); soon(at ? `w-deliver-${at - 1}` : "w-deliver"); };
  if (still) return <ul className="hand-in">{deliverables.map(item => <li key={item.name}><code>{item.format === "change-set" ? "the changed files" : item.name}</code> <span>{item.format === "change-set" ? "of the project" : KINDS[item.format]}</span></li>)}</ul>;
  return (
    <div className="labelled hand-in-row"><span id="w-deliver-label">Deliver</span><div>
      <ul className="hand-in" aria-labelledby="w-deliver-label">{rows.map((item, at) => <li key={at}>
        {item?.format === "change-set" ? <><span id={at ? `w-deliver-${at}` : "w-deliver"} tabIndex={-1}>the changed files of the project</span></>
          : <><FileName id={at ? `w-deliver-${at}` : "w-deliver"} label={`Name of file ${at + 1}`} value={item?.name ?? ""} taken={names.filter((_, index) => index !== at)} placeholder="report.md" onText={name => item ? keeper.change(from => renamed(from, at, name)) : add(name)} />
            {item && <Pick label={`Kind of ${item.name}`} value={item.format} options={Object.fromEntries(Object.entries(KINDS).filter(([kind]) => kind !== "change-set"))} onChange={format => keeper.change(from => ({ ...from, deliverables: from.deliverables!.map((each, index) => index === at ? { ...each, format: format as DeliverableFormat } : each) }))} />}</>}
        {item && <Drop label={`Remove ${item.format === "change-set" ? "the changed files" : item.name}`} onClick={() => drop(at)} />}
      </li>)}</ul>
      <p className="more-of">{deliverables.length > 0 && !adding && deliverables.length < 20 && <button type="button" className="inline" onClick={() => { setAdding(true); soon(`w-deliver-${deliverables.length}`); }}>Another file</button>}{!project && <button type="button" className="inline" onClick={() => add(free(number => number === 1 ? "changes" : `changes-${number}`, names), "change-set")}>{deliverables.length ? "Changes to a project" : "or changes to a project"}</button>}</p>
    </div></div>
  );
}

/** Who does it, for how long, and how often. */
function Taking({ sheet: { draft }, keeper }: Part) {
  const { participation = {}, capacity } = draft, { mode = "open", reservationMinutes = 30, maxHoldMinutes, maxReservationsPerAccount, cooldownMinutes, maxRevisions = 1 } = participation;
  const set = (part: Partial<Terms>) => keeper.change(from => ({ ...from, participation: trimmed({ ...from.participation, ...part }) }));
  const hold = <Pick id="w-hold" label="How long one has for it" value={reservationMinutes} options={lengths(HOLDS, reservationMinutes)} onChange={next => set({ reservationMinutes: next, maxHoldMinutes: maxHoldMinutes && maxHoldMinutes < next ? undefined : maxHoldMinutes })} />;
  return (
    <>
      <p>until <Moment id="w-until" value={draft.submissionDeadline} onValue={submissionDeadline => keeper.change({ submissionDeadline })} />. They <Pick id="w-again" label="Replacing a delivery" value={maxRevisions} options={AGAIN} onChange={next => set({ maxRevisions: next })} />.</p>
      <p><Pick label="Who can do it" value={mode} options={WAYS} onChange={next => keeper.change(from => withMode(from, next))} />{mode === "open" ? <>. There {capacity === 1 ? "is" : "are"} <Figure id="w-places" label="Places" whole least={1} most={1000} wide={1} value={capacity} placeholder="3" onValue={next => keeper.change({ capacity: next })} /> {capacity === 1 ? "place" : "places"}, and everybody works alone. A place is held for {hold}.</>
        : mode === "claim" ? <> and has {hold} for it. If they do not deliver in time, it is free for the next one.</> : <>. Nobody starts before that. Whoever I choose has {hold} for it.</>}</p>
      <More title="More about time and places">
        <Setting name="More time"><Pick id="w-more-time" label="More time" value={maxHoldMinutes ?? 0} options={{ 0: "nobody can take more time", ...Object.fromEntries(Object.entries(lengths(MORE_TIME.filter(each => each > reservationMinutes), maxHoldMinutes)).map(([minutes, text]) => [minutes, `up to ${text} in total`])) }} onChange={next => set({ maxHoldMinutes: next || undefined })} /></Setting>
        {mode !== "assigned" && <><Setting name="One account"><>can take {mode === "claim" ? "it" : "a place"} <Pick id="w-tries" label="How often one account can take it" value={maxReservationsPerAccount ?? 0} options={{ ...(mode === "claim" ? Object.fromEntries(Object.entries(TRIES).filter(([times]) => times !== "0")) : TRIES), ...(maxReservationsPerAccount && !TRIES[maxReservationsPerAccount] ? { [maxReservationsPerAccount]: `${maxReservationsPerAccount} times` } : {}) }} onChange={next => set({ maxReservationsPerAccount: next || undefined })} /></></Setting>
          <Setting name="Between tries"><Pick id="w-pause" label="Pause between two tries" value={cooldownMinutes ?? 0} options={{ 0: "no pause", ...lengths(PAUSES, cooldownMinutes) }} onChange={next => set({ cooldownMinutes: next || undefined })} /></Setting></>}
      </More>
    </>
  );
}

const WAYS_IN = [["github", "From GitHub"], ["folder", "A folder"], ["archive", "An archive"]] as const;
/** The files of a project that the work starts from, as they are now. */
export function ProjectTray({ open, onClose, keeper, sheet, onLeft }: { open: boolean; onClose: () => void; keeper: Keeper; sheet: Sheet; onLeft: (left: string[]) => void }) {
  const [way, setWay] = useState<typeof WAYS_IN[number][0]>("github"), [github, setGithub] = useState(""), [at, setAt] = useState(""), coming = sheet.coming.find(item => item.name === PROJECT);
  const take = async (from: Origin) => { const done = await addProject(keeper, from); if (done) { onLeft(done.left); onClose(); } };
  return (
    <Tray open={open} onClose={onClose} title="Which project should they change?">
      <p>Vector copies its files as they are now. Later changes to it do not change this agreement.</p>
      <div className="switch" role="group" aria-label="Where it comes from">{WAYS_IN.map(([id, text]) => <button key={id} type="button" aria-pressed={way === id} onClick={() => setWay(id)}>{text}</button>)}</div>
      {way === "github" ? <form className="tray-form" onSubmit={event => { event.preventDefault(); if (github.trim() && !coming) void take({ github, at }); }}>
        <label>Address of a public repository<input type="text" value={github} placeholder="https://github.com/owner/name" autoComplete="off" spellCheck={false} onChange={event => setGithub(event.target.value)} /></label>
        <label>Branch, tag or commit<input type="text" value={at} placeholder="its main branch" autoComplete="off" spellCheck={false} onChange={event => setAt(event.target.value)} /></label>
        <div className="tray-actions"><Button type="submit" look="main" busy={Boolean(coming)} disabled={!github.trim()}>{coming ? `${coming.what}…` : "Copy it"}</Button></div></form>
        : way === "folder" ? <div className="tray-form"><p>Everything in the folder comes along, except <code>.git</code> and installed packages. <strong>Take out passwords and keys first.</strong> Whoever can open the files can read all of them.</p>
          <p>A browser cannot see which files can be executed. For a private Git project the archive is better.</p>
          <FromDisk folder disabled={Boolean(coming)} onFiles={folder => void take({ folder })}>{coming ? `${coming.what}…` : "Choose the folder"}</FromDisk></div>
        : <div className="tray-form"><p>Make it in the folder of your Git project. It holds the committed files, without the history.</p><Code value="vector repo pack --output repository.tar" />
          <p>For an earlier commit or a tag, add <code>--commit NAME</code>.</p><FromDisk accept=".tar" disabled={Boolean(coming)} onFiles={([archive]) => void take({ archive })}>{coming ? `${coming.what}…` : "Choose the archive"}</FromDisk></div>}
      {coming?.share !== undefined && <progress max={1} value={coming.share} aria-label="How much has arrived" />}
      {sheet.fault && !coming && <p className="problem" role="alert">{sheet.fault}</p>}
    </Tray>
  );
}

const GETS = { all: "everybody gets it", checks: "only the checks read it" } as const;
/** What they start from: at most one project, and any other files. */
function StartFrom({ sheet, keeper, project: { choose, choosing, left } }: Part) {
  const { task, draft, coming, fault } = sheet, still = useContext(Frozen), project = task?.materials.find(item => item.kind === "repository"), files = [...(task?.materials.filter(item => item.kind !== "repository") ?? []), ...(task?.inputs ?? [])];
  const needed = draft.deliverables?.some(item => item.format === "change-set"), given = Boolean(project) || files.some(item => !("visibility" in item) || item.visibility !== "hidden"), work = draft.work ?? { access: "open" as const }, open = work.access === "open";
  const say = (part: Partial<NonNullable<AgreementDraft["work"]>>) => keeper.change(from => ({ ...from, work: trimmed({ ...(from.work ?? { access: "open" }), ...part }) as NonNullable<AgreementDraft["work"]> }));
  const about = (key: "runtime" | "setup" | "test", name: string, placeholder: string, mono?: boolean) => <Setting name={name}><Word label={name} mono={mono} wide={14} most={key === "runtime" ? 200 : 1000} value={work[key] ?? ""} placeholder={placeholder} onText={text => say({ [key]: text || undefined })} /></Setting>;
  if (still && !project && !files.length) return null;
  return (
    <div className="start-from">
      {(project || files.length > 0 || coming.length > 0) && <p>They start from</p>}
      <ul className="files-in">
        {project?.repository && <li><code>{project.name}</code><span>{lower(count(project.repository.fileCount, "file"))}, {size(project.repository.contentBytes)}. <SourceNote source={project.repository.source} /></span><Drop label={`Remove the project ${project.name}`} onClick={() => void dropProject(keeper)} /></li>}
        {files.map(item => { const input = "visibility" in item ? item as SponsoredTaskDetail["inputs"][number] : null; return <li key={item.id}><code>{item.name}</code><span>{size(item.sizeBytes)}</span>
          {input && canHide(input.name, input.sizeBytes) ? <Pick label={`Who gets ${item.name}`} value={input.visibility === "hidden" ? "checks" : "all"} options={GETS} onChange={who => void giveTo(keeper, input, who === "checks")} /> : <span>{GETS.all}</span>}
          <Drop label={`Remove ${item.name}`} onClick={() => void dropFile(keeper, item.name)} /></li>; })}
        {coming.filter(item => item.name !== PROJECT || !choosing).map(item => <li key={`coming ${item.name}`} data-coming="" role="status"><code>{item.name}</code><span>{item.what}…</span>{item.share !== undefined && <progress max={1} value={item.share} aria-label={`How much of ${item.name} has arrived`} />}</li>)}
      </ul>
      {fault && !choosing && <p className="problem" role="alert">{fault} <button type="button" className="inline" onClick={keeper.forgive}>All right</button></p>}
      {left.length > 0 && <p className="aside-note">Not taken along: {list(left)}. They are made again when somebody installs the project.</p>}
      {!still && <p className="more-of"><FromDisk many onFiles={chosen => void addFiles(keeper, chosen)}>{files.length ? "Add more files" : project ? "Add other files" : "Add the files that they start from"}</FromDisk>{(needed || project) && <button type="button" id="w-project" className="inline" onClick={choose}>{project ? "Take another project" : "Choose the project"}</button>}</p>}
      {given && <>
        <p><Pick label="Who can open the files" value={work.access} options={{ open: "Everybody with an account can open them", participants: "Only who takes part can open them" }} onChange={access => say({ access })} />.{!open && " The others read this about them:"}</p>
        {!open && <Grow id="w-about" label="What the others may know about the files" value={work.summary ?? ""} maxLength={2000} placeholder="What kind of files are they, and how much is it?" onText={summary => say({ summary: summary || undefined })} />}
        <More title={project ? "How to work with the project" : "How to work with the files"}>{about("runtime", "It runs on", "Node.js 24")}{about("setup", "Set it up with", "npm ci", true)}{about("test", "Try it with", "npm test", true)}</More></>}
    </div>
  );
}

export function TheWork(part: Part) {
  const { continues } = part.sheet.task ?? {};
  return <section data-stage="work"><h3>The work</h3><div className="says">
    {continues && <p>It goes on from <Link className="inline" to={`/agreements/${continues.taskId}`} move="open">{continues.title}</Link>. {continues.materials.length ? "The work that you accepted there is among the files." : "The work that you accepted there is no longer among the files."}</p>}
    <Deliver {...part} /><Taking {...part} /><StartFrom {...part} />
  </div></section>;
}
