import { useMemo, useRef, useState } from "react";
import { beforeOf, changedFiles, differences, originalOf, sideOf } from "@/lib/app-data/differences";
import type { ListedFile } from "@/lib/app-data/tree";
import type { SubmissionEvidenceView } from "@/lib/app-data/types";
import { artifactUrl } from "@/lib/app-data/work";
import { size } from "@/lib/app-data/words";
import { useChanges, useDelivery } from "../facts";
import { Code } from "./code";
import { Shown, Tree } from "./files";
import { Button, Pick, Switch, Tray } from "./kit";
import { bestOf } from "./preview";
import { Change, Failed, Loading, type Mark } from "./sheet";

type Artifact = SubmissionEvidenceView["artifacts"][number];
interface Item { key: string; title: string; artifact: Artifact; file?: ListedFile }
const SAID = { added: "This file is new.", modified: "", deleted: "This file is deleted." } as const;

/** Few files stand next to each other. Many are a list of folders behind the name of the one that is shown. */
function PickFile({ items, now, onChange }: { items: Item[]; now: Item; onChange: (key: string) => void }) {
  const box = useRef<HTMLDetailsElement>(null), at = items.indexOf(now);
  if (items.length < 2) return null;
  if (items.length < 5 && items.reduce((sum, item) => sum + item.title.length, 0) < 64) return <Switch label="Delivered files" value={now.key} options={items.map(item => [item.key, item.title] as const)} onChange={onChange} />;
  return (
    <div className="pick-file">
      <details ref={box}><summary><strong>{now.title}</strong><span>{at + 1} of {items.length} files</span></summary>
        <Tree files={items.map(item => item.file ?? { path: item.title, sizeBytes: item.artifact.sizeBytes ?? 0 })} label="Delivered files" selected={now.title} onSelect={path => { onChange(items.find(item => item.title === path)!.key); if (box.current) box.current.open = false; }} /></details>
      <button type="button" className="step" disabled={at === 0} aria-label="The file before" onClick={() => onChange(items[at - 1].key)}><svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.500 4.500L7 10L12.500 15.500" /></svg></button>
      <button type="button" className="step" disabled={at === items.length - 1} aria-label="The next file" onClick={() => onChange(items[at + 1].key)}><svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.500 4.500L13 10L7.500 15.500" /></svg></button>
    </div>
  );
}

/** How a change gets into the reader's own project: as a branch with exactly these files, made on their own computer. */
export function Take({ submissionId, artifact, startedFrom, main }: { submissionId: string; artifact: Artifact; startedFrom?: string; /** It is what the reader came for. */ main?: boolean }) {
  const [open, setOpen] = useState(false), short = submissionId.slice(0, 8), file = `changes-${short}.tar`;
  return (
    <div className={main ? "choices" : "take"}>
      {main ? <Button look="main" onClick={() => setOpen(true)}>Bring it into your project</Button> : <button type="button" className="inline" onClick={() => setOpen(true)}>Bring it into your project</button>}
      <a className="inline" href={artifactUrl(submissionId, artifact.name, { view: "repository" })} download={`repository-${short}.tar`}>Download the whole project</a>
      <a className="inline" href={artifactUrl(submissionId, artifact.name)} download={file}>Download only the changes</a>
      <Tray open={open} onClose={() => setOpen(false)} title="Bring it into your project">
        <ol className="steps">
          <li><p>Download the changes: <a className="inline" href={artifactUrl(submissionId, artifact.name)} download={file}>{file}</a>.</p></li>
          <li><p>Run this next to it. It adds a branch with exactly the delivered files, on top of the version that everybody started from, and changes nothing else.</p><Code title="In your terminal" value={`vector work apply ${file} --repo PATH_TO_YOUR_PROJECT${startedFrom ? ` --commit ${startedFrom}` : ""} --tree ${artifact.change!.resultTree}`} /></li>
          <li><p>Look at the branch and merge it like any other. If your project has moved on since then, run its tests again after that: the checks here covered the version that everybody started from.</p></li>
        </ol>
        <p className="small">Without Git, download the whole project instead. Its files have the fingerprint <code>{artifact.change!.resultTree}</code>, the same that was delivered and judged.</p>
      </Tray>
    </div>
  );
}

/** What somebody delivered, one file at a time on paper. Of a project only what changed. `others`: deliveries that the viewer may put next to it. */
export function Delivered({ taskId, delivery, others = [], start, take = true, save, mark }: { taskId: string; delivery: SubmissionEvidenceView; others?: { id: string; name: string }[]; /** The file that a requirement is about. */ start?: string; take?: boolean; /** The reader is here to get the files. */ save?: boolean; /** What stands out in a text. */ mark?: Mark }) {
  const { id } = delivery.submission, change = delivery.artifacts.find(item => item.change), [chosen, setChosen] = useState<string | null>(null), [beside, setBeside] = useState(""), other = others.find(item => item.id === beside) ?? null;
  const mine = useChanges(change ? id : null, change?.name ?? ""), theirs = useChanges(change && other ? other.id : null, change?.name ?? ""), rival = useDelivery(other && !change ? other.id : null);
  const changed = useMemo(() => !mine.data || (other && !theirs.data) ? null : other ? differences(theirs.data!, mine.data) : changedFiles(mine.data), [mine.data, theirs.data, other]);
  const items = useMemo<Item[]>(() => delivery.artifacts.flatMap((artifact): Item[] => artifact.change ? (changed ?? []).map(file => ({ key: `${artifact.name}/${file.path}`, title: file.path, artifact, file })) : [{ key: artifact.name, title: artifact.name, artifact }]), [delivery.artifacts, changed]);
  const best = bestOf(delivery.artifacts.map(({ name, format, sizeBytes = 0 }) => ({ name, format, sizeBytes, change: null })))?.name, now = items.find(item => item.key === chosen) ?? items.find(item => item.artifact.name === start) ?? items.find(item => item.artifact.name === best) ?? items[0], broken = mine.error && !mine.data ? mine : theirs.error && !theirs.data ? theirs : null;
  const names: [string, string] = [other ? other.name : "Before", other ? "This one" : "After"];
  return (
    <div className="delivered">
      {(items.length > 1 || others.length > 0) && <div className="delivered-bar">{now && <PickFile items={items} now={now} onChange={setChosen} />}{others.length > 0 && <p className="beside">{other || change ? "Compared with " : "Shown "}<Pick label="Compare it with" value={beside} options={{ "": change ? "the original" : "on its own", ...Object.fromEntries(others.map(item => [item.id, item.name])) }} onChange={setBeside} /></p>}</div>}
      {broken ? <div className="sheet"><Failed error={broken.error} again={broken.again} /></div> : change && !changed && !(now && !now.file) ? <div className="sheet"><Loading lines={7} /></div>
        : !now ? <div className="sheet"><p className="sheet-note">{other ? "Both deliver exactly the same files." : "Nothing in the project is different."}</p></div>
        : now.file ? (() => {
          const original = beforeOf([mine.data, theirs.data], now.title), after = sideOf(taskId, id, now.artifact.name, mine.data!, now.title, original), before = other ? sideOf(taskId, other.id, now.artifact.name, theirs.data!, now.title, original) : originalOf(taskId, mine.data!, now.title, original), note = other ? "" : SAID[now.file.change!];
          return <Shown key={`${now.key}/${beside}`} code file={{ url: after?.url ?? "", name: now.title, sizeBytes: now.file.sizeBytes }} still={!after}>{note && <p className="sheet-note">{note}</p>}<Change path={now.title} before={before} after={after} names={names} /></Shown>;
        })()
        : (() => {
          const { name, sizeBytes = 0, format } = now.artifact, file = { url: artifactUrl(id, name), name, sizeBytes, format }, match = rival.data?.artifacts.find(item => item.name === name);
          if (!other) return <Shown key={now.key} file={file} mark={mark} />;
          return <Shown key={`${now.key}/${beside}`} code file={file}>{match ? <Change path={name} before={{ url: artifactUrl(other.id, name), sizeBytes: match.sizeBytes ?? 0 }} after={file} names={names} /> : rival.error ? <Failed error={rival.error} again={rival.again} /> : <Loading lines={7} />}</Shown>;
        })()}
      {now?.artifact.source?.pullRequest && <p className="small">Whoever delivered it names <a className="inline" href={now.artifact.source.pullRequest} target="_blank" rel="noreferrer noopener nofollow">this pull request</a> as its origin. Vector judged only the files that you see here.</p>}
      {save && now && !now.file && <div className="choices"><a className="button button-main" href={artifactUrl(id, now.artifact.name)} download={now.artifact.name}>Download {now.artifact.name}</a><span className="small">{size(now.artifact.sizeBytes ?? 0)}, exactly as it was checked</span></div>}
      {change && take && !(save && now && !now.file) && <Take submissionId={id} artifact={change} startedFrom={delivery.startedFrom} main={save} />}
    </div>
  );
}
