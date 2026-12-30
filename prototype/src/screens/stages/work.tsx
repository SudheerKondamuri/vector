import { useState, type FormEvent } from "react";
import { workCommands } from "@/lib/app-data/cli-commands";
import { participantName } from "@/lib/app-data/participants";
import type { Material } from "@/lib/app-data/types";
import { document, file, now, set, useStore, type Sent, type Terms } from "../../data";
import { count, day, holds, lower, noun } from "../../lib/say";
import { Link } from "../../router";
import { Button, Copy, Tray } from "../../ui/kit";
import { Delivered } from "../../ui/sheet";
import { Head, Mark, size, type StageProps } from "./shared";

const record = ({ won, submitted, lapsed }: { won: number; submitted: number; lapsed: number }) => submitted ? `${won ? `Won ${won} of ${submitted} agreements here` : `Delivered ${submitted} times here and won none yet`}. ${lapsed ? `Let ${lower(count(lapsed, "place", "places"))} go unused` : "Never let a place go unused"}.` : "New here. This would be their first agreement.";

export function Work(props: StageProps) {
  const { id, terms, person, role, entry } = props, store = useStore(), proposals = person.proposals[id] ?? [], materials = person.materials[id] ?? terms.materials ?? [], review = person.reviews[id], place = store.places.includes(id);
  const sent = store.sent[id], offered = id in store.offers || person.participation.proposals.some(item => item.taskId === id), own = review?.candidates.find(item => item.id === review.ownSubmission), last = own ? person.submissions[own.id]?.submission.revision ?? 1 : 0;
  if (proposals.length) return <Offers {...props} />;
  // Somebody can deliver with a place, or once more when the last version fails and the terms allow another one.
  const delivered = review?.candidates ?? [], [one, many] = noun(terms), open = !review || review.stage === "submission", more = (terms.policies?.participation.maxRevisions ?? 1) > last && own?.outcomes.some(item => item.status === "failed");
  const about = terms.feasibility, starts = !sent && !offered && (place || (role === "participant" && open && (!own || more)));
  return (
    <>
      {offered && <section><Head title="Your offer is with the sponsor.">They choose one person, {day(terms.submissionDeadline)} at the latest. You hear from us either way.</Head>{store.offers[id] && <div className="sheet offer-own"><div className="prose">{store.offers[id].split("\n\n").map((part, at) => <p key={at}>{part}</p>)}</div></div>}</section>}
      {sent && <section><Head title="Your work is in.">Vector checks it now, by the rules that you accepted. You hear from us when the result is there. <span className="stand-in">The check itself does not run in this prototype</span></Head>
        <ol className="arrived"><li><Link to={`/agreements/${id}/checks`} move="none"><strong>You</strong><span>{sent.map(item => item.files > 1 ? `${item.name}, ${lower(count(item.files, "file", "files"))}` : `${item.name}, ${size(item.bytes)}`).join(" · ")}</span><span>First version</span><time dateTime={new Date(now).toISOString()}>{day(new Date(now).toISOString())}</time><Mark status="waiting" /></Link></li></ol></section>}
      {starts && <section className="start"><Head title={own ? "Send the next version" : "Your place is held. Start here."}>{own ? "It replaces the last one, and only the last one counts." : `You have ${holds(terms)}. Work with your agent, or by yourself.`}</Head><Ways id={id} terms={terms} again={Boolean(own)} self={store.intent === "self"} onSent={files => { set(from => ({ sent: { ...from.sent, [id]: files } })); props.say("Your work is in."); }} /></section>}
      {delivered.length > 0 && <section><Head title={`${count(delivered.length, `${one} is`, `${many} are`)} in`}>{review.stage === "submission" ? `Everybody can deliver until ${day(terms.submissionDeadline)}. Only the last version counts.` : "Nobody can deliver any more. This is what counts."}</Head>
        <ol className="arrived">{delivered.map(item => { const sent = person.submissions[item.id], versions = review.revisions[item.id] ?? [], files = review.deliveries?.[item.id] ?? [], at = versions.at(-1)?.createdAt ?? sent?.submission.createdAt; return (
          <li key={item.id} data-asked={entry === item.id || undefined}><Link to={`/agreements/${id}/checks?entry=${item.id}`} move="none"><strong>{item.id === review.ownSubmission ? "You" : participantName(review, item.id)}</strong><span>{files.map(each => `${each.name === "changes" ? "Changed files" : each.name}, ${size(each.sizeBytes)}`).join(" · ")}</span><span>{versions.length > 1 ? `Version ${versions.length}` : "First version"}</span>{at && <time dateTime={at}>{day(at)}</time>}<Mark status={item.outcomes.some(each => each.status === "failed") ? "failed" : "passed"} /></Link></li>
        ); })}</ol></section>}
      <section><Head title="What the work starts from">{terms.work && "summary" in terms.work && typeof terms.work.summary === "string" ? terms.work.summary : materials.length ? "Everybody who takes part gets the same files, byte for byte." : about?.count ? "The files are only for whoever does the work." : "This agreement needs no files. The terms say everything."}</Head>
        {!materials.length && about?.count ? <p className="nothing">{terms.policies?.participation.mode === "assigned" ? "The person whom the sponsor chooses gets" : "With a place you get"} {about.repository ? `a project with ${lower(count(about.repository.fileCount, "file", "files"))}` : lower(count(about.count, "file", "files"))}, {size(about.repository?.contentBytes ?? about.sizeBytes)}.</p> : <Files key={materials.length} id={id} terms={terms} materials={materials} />}</section>
    </>
  );
}

const asFolder = (element: HTMLInputElement | null) => { element?.setAttribute("webkitdirectory", ""); };

/** Two ways to the same end: an agent works with the commands, a person hands the files in here. What somebody chose at the beginning comes first. */
function Ways({ id, terms, again, self, onSent }: { id: string; terms: Terms; again: boolean; self: boolean; onSent: (files: Sent[]) => void }) {
  const all = workCommands(id, terms.manifestHash), commands = again ? all.split("\n").filter(line => /^(cd|vector work (check|submit))/.test(line)).join("\n") : all;
  const agent = <div key="agent"><h3>With your agent</h3><p>{again ? "It has the folder already." : "It makes a folder with the terms and the files, and checks them against the seal."}</p><div className="code"><header><span>In your terminal</span><Copy value={commands} /></header><pre tabIndex={0}>{commands}</pre></div></div>;
  const hand = <Deliver key="self" terms={terms} onSent={onSent} />;
  return <div className="ways">{self ? [hand, agent] : [agent, hand]}</div>;
}

function Deliver({ terms, onSent }: { terms: Terms; onSent: (files: Sent[]) => void }) {
  const [files, setFiles] = useState<Record<string, Sent>>({}), [over, setOver] = useState<string | null>(null), [tried, setTried] = useState(false), [busy, setBusy] = useState(false), times = terms.policies?.participation.maxRevisions ?? 1;
  const list = terms.deliverables, missing = list.filter(item => !files[item.name]).map(item => item.format === "change-set" ? "the folder" : item.name);
  const take = (name: string, chosen: FileList | null) => { const all = [...chosen ?? []]; if (all.length) setFiles(from => ({ ...from, [name]: { name: all[0].webkitRelativePath.split("/")[0] || all[0].name, bytes: all.reduce((sum, each) => sum + each.size, 0), files: all.length } })); };
  const send = (event: FormEvent) => { event.preventDefault(); setTried(true); if (missing.length || busy) return; setBusy(true); window.setTimeout(() => onSent(list.map(item => files[item.name])), 800); };
  return (
    <form className="deliver" onSubmit={send}>
      <h3>By yourself</h3><p>{list.length === 1 ? "Finished? Put it here." : "Finished? Put the files here."}</p>
      <div className="sheet">{list.map(({ name, format }) => { const folder = format === "change-set", file = files[name]; return (
        <label key={name} className="slot" data-full={Boolean(file) || undefined} data-over={over === name || undefined} onDragEnter={() => setOver(name)} onDragLeave={() => setOver(null)} onDrop={() => setOver(null)}>
          <input type="file" multiple={folder} ref={folder ? asFolder : undefined} onChange={event => take(name, event.target.files)} />
          <strong>{folder ? "The project with your changes" : name}</strong>
          <span>{file ? `${file.name}, ${folder ? `${lower(count(file.files, "file", "files"))}, ` : ""}${size(file.bytes)}` : folder ? "Choose its folder. Only what you changed is sent." : "Choose the file, or drop it here."}</span>
        </label>); })}</div>
      {tried && missing.length > 0 && <p className="slot-error" role="alert">Add {missing.join(" and ")} first.</p>}
      <div className="tray-actions"><Button type="submit" look="main" busy={busy}>{busy ? "Sending…" : "Deliver"}</Button><p className="small">{times === 1 ? "You can deliver once." : `You can deliver ${lower(count(times, "time", "times"))}. The last one counts.`}</p></div>
    </form>
  );
}

/** Offers side by side. The one who is chosen gets the work, and the other cords end here. */
function Offers({ id, terms, person, entry, say }: StageProps) {
  const store = useStore(), proposals = person.proposals[id], picked = store.picked[id], [choice, setChoice] = useState<string | null>(null), name = (which: string | null) => proposals.find(item => item.id === which)?.participant ?? "";
  return (
    <>
      <Head title={picked ? `${name(picked)} does it.` : "Who should do it?"}>{picked ? `They hold the work for ${holds(terms)}. The others were told, and their offers are kept.` : `The one you choose holds the work for ${holds(terms)}. Nobody sees the offers of the others.`}</Head>
      <div className="offers-table">{proposals.map(item => (
        <article key={item.id} data-lit={picked === item.id || undefined} data-dim={(picked && picked !== item.id) || undefined} data-asked={entry === item.id || undefined}>
          <header><h3>{item.participant}</h3><time dateTime={item.createdAt}>{day(item.createdAt)}</time><p>{record(item.record)}</p></header>
          <div className="sheet"><div className="prose">{item.message.split("\n\n").map(part => <p key={part}>{part}</p>)}</div></div>
          {!picked && <Button look="main" onClick={() => setChoice(item.id)}>Choose {item.participant}</Button>}{picked === item.id && <p className="settled"><Mark status="passed" /> Chosen by you</p>}
        </article>
      ))}</div>
      <Tray open={choice !== null} onClose={() => setChoice(null)} title={`Give the work to ${name(choice)}?`} place="middle">
        <p className="tray-text">They can start at once and hold the work for {holds(terms)}. If nothing is delivered by then, you can choose again.</p>
        <div className="tray-actions"><Button look="main" onClick={() => { set({ picked: { ...store.picked, [id]: choice! } }); setChoice(null); say("Chosen. They can start now."); }}>Give them the work</Button><Button onClick={() => setChoice(null)}>Not yet</Button></div>
      </Tray>
    </>
  );
}

/** What the page shows of a table. A long one was recorded only from its beginning, and then this says so. */
function rows(key: string, bytes: number) {
  const read = /\.csv$/.test(key) ? document(key) : undefined, whole = (file(key)?.length ?? 0) >= bytes;
  return read?.kind !== "table" ? size(bytes) : whole ? `${lower(count(read.rows.length, "row", "rows"))}, ${size(bytes)}` : `${size(bytes)}, the first ${read.rows.length} rows are shown`;
}
function Files({ id, terms, materials }: { id: string; terms: Terms; materials: Material[] }) {
  const [name, setName] = useState(materials[0]?.name ?? ""), shown = materials.find(item => item.name === name);
  if (!materials.length) return null;
  const passed = terms.continues?.some(item => item.name === name);
  return (
    <div className="files">
      <ul aria-label="Files">{materials.map(item => <li key={item.id}><button type="button" aria-pressed={item.name === name} onClick={() => setName(item.name)}><strong>{item.name}</strong><small>{item.repository ? `${item.repository.fileCount} files, fixed version` : rows(`${id}/${item.name}`, item.sizeBytes)}</small></button></li>)}</ul>
      {shown && <div className="sheet" role="region" aria-label={shown.name} tabIndex={0}>{shown.repository ? <div className="prose"><h3>{shown.name}</h3><p>A project with {shown.repository.fileCount} files, {size(shown.repository.contentBytes)} together. Everybody starts from the same version{shown.repository.source.kind === "git" ? <>, commit <code>{shown.repository.source.commit.slice(0, 10)}</code></> : null}.</p>{terms.work && "test" in terms.work && terms.work.test ? <p>Its own tests run with <code>{String(terms.work.test)}</code>.</p> : null}</div>
        : /\.png$/.test(shown.name) ? <img className="picture" src={file(`${id}/${shown.name}`)} alt={shown.name} /* eslint-disable-line @next/next/no-img-element -- a recorded file */ /> : <Delivered id={id} name={shown.name} />}
        {passed && <p className="sheet-note">This is the accepted work of an earlier agreement, byte for byte.</p>}</div>}
    </div>
  );
}
