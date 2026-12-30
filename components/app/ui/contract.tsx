import { Fragment, type ReactNode } from "react";
import { PERSON } from "@/lib/app-data/course";
import type { Funds } from "@/lib/app-data/funds";
import { exactly, fileTitle, formatText, how, moments, wins } from "@/lib/app-data/judge";
import type { DiscoveryTask, TaskRole } from "@/lib/app-data/types";
import { count, full, lower } from "@/lib/app-data/words";
import { Code } from "./code";
import { Seal } from "./seal";

/** A text as somebody typed it, in its own paragraphs and lines. */
export const Paragraphs = ({ text, className }: { text: string; className?: string }) => text.trim().split(/\n\s*\n/).map((part, index) => <p key={index} className={`typed${className ? ` ${className}` : ""}`}>{part}</p>);
export const When = ({ iso }: { iso: string }) => <time dateTime={iso} title={`${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC`}>{full(iso)}</time>;

/** What somebody gets to start with, by name as far as the viewer may know it. */
export function startOf({ materials, feasibility }: DiscoveryTask): ReactNode {
  const project = materials ? materials.find(item => item.repository)?.repository : feasibility?.repository, amount = materials?.length ?? feasibility?.count ?? 0, files = amount - (project ? 1 : 0);
  const named = materials && files < 5 ? materials.filter(item => !item.repository) : null;
  return amount ? <>{project && `A project with ${lower(count(project.fileCount, "file"))}${files ? named ? ", and " : ` and ${lower(count(files, "more file"))}` : ""}`}{named ? named.map((item, index) => <Fragment key={item.id}>{index > 0 && (index === named.length - 1 ? " and " : ", ")}<code>{item.name}</code></Fragment>) : !project && count(files, "file")}</> : null;
}

/** The text that everybody signs up to, in the order in which people ask: why, what, how it is judged, what it pays, by when. */
export function Contract({ task, funds, role, network, title, print = task.manifestHash, work, record }: {
  task: DiscoveryTask; funds: Funds; role: TaskRole | null; network: string; /** Another title and seal while somebody tries what a changed letter does. */ title?: string; print?: string; /** Leads to the files. */ work?: ReactNode; /** The same agreement as data. */ record?: ReactNode;
}) {
  const { policies, selection } = task, hidden = task.feasibility?.hiddenChecks ?? 0, begin = startOf(task);
  return (
    <article className="sheet contract" aria-label="The agreement">
      <div className="contract-seal" data-other={print !== task.manifestHash || undefined}><Seal print={print} size={116} wires={5} /></div>
      <h2 data-place="paper">{title ?? task.title}</h2>
      <Paragraphs text={task.objective} className="contract-why" />
      {task.scope.trim() && <section><h3>Limits</h3><div><Paragraphs text={task.scope} /></div></section>}
      {begin && <section><h3>To start with</h3><div><p>{task.work?.summary ?? <>{begin}.</>} {work}</p></div></section>}
      <section><h3>What to deliver</h3><ul className="contract-files">{task.deliverables.map(item => <li key={item.name}><code>{fileTitle(item)}</code><span>{formatText(item.format)}</span></li>)}</ul></section>
      <section><h3>What good work is</h3><div><ol className="contract-needs">{task.criteria.map(item => {
        const exact = item.method === PERSON ? null : exactly(item, task.deliverables.find(each => each.name === item.deliverable)?.format, task.setupCheck?.results.find(each => each.criterion === item.id)), more = exact && (exact.lines.length > 0 || exact.commands.length > 0 || exact.schema !== undefined);
        return <li key={item.id} data-person={item.method === PERSON || undefined}><p>{item.description}</p><small>{how(item)}{task.deliverables.length > 1 && ` It is about ${lower(fileTitle(task.deliverables.find(each => each.name === item.deliverable) ?? { name: item.deliverable, format: "" }))}.`}</small>
          {more && <details><summary>Exactly how</summary>{exact.commands.length > 0 && <Code title="It runs" value={exact.commands.join("\n")} />}{exact.lines.length > 0 && <ul>{exact.lines.map((line, index) => <li key={index}>{line}</li>)}</ul>}{exact.schema !== undefined && <Code title="JSON Schema" value={JSON.stringify(exact.schema, null, 2)} />}</details>}</li>;
      })}</ol>{hidden > 0 && <p className="contract-hidden">{count(hidden, "file that the checks use stays", "files that the checks use stay")} hidden. {hidden === 1 ? "It was" : "They were"} fixed with this text, so nobody can change {hidden === 1 ? "it" : "them"} either.</p>}</div></section>
      <section><h3>Who wins</h3><div><p>{wins(task)}</p>{selection.rules && <Paragraphs text={selection.rules} />}</div></section>
      <section><h3>What it pays</h3><div><p><strong>{task.reward.display}</strong> for one result, on {network}. {funds.text}{funds.held && !funds.trouble && role !== "sponsor" ? " The sponsor cannot take it back early." : ""}</p></div></section>
      <section><h3>When</h3><dl className="contract-dates">{moments(task).map(({ label, at, more }) => <div key={label}><dt>{label}</dt><dd>{at && <When iso={at} />}{more && <small>{more}</small>}</dd></div>)}</dl></section>
      {policies && <details><summary>Every rule in full</summary>
        <h4>Taking part</h4><p>{policies.participation.summary}</p>
        <h4>Deciding and paying</h4>{[policies.settlement.summary, policies.selection?.summary, policies.correction.summary].filter(Boolean).map(text => <p key={text}>{text}</p>)}
        <h4>If nobody settles it</h4><p>{policies.fallback.summary}</p>
        {policies.fallback.limitations.length > 0 && <><h4>What you should know</h4><ul>{policies.fallback.limitations.map(item => <li key={item}>{item}</li>)}</ul></>}</details>}
      {record}
    </article>
  );
}
