import { useMemo, useState, type ReactNode } from "react";
import { useLive } from "@/lib/app-data/live";
import { isPicture } from "@/lib/app-data/pictures";
import { above, findFiles, firstFile, MOST_FILES, treeOf, type Folder, type ListedFile } from "@/lib/app-data/tree";
import type { Material } from "@/lib/app-data/types";
import { count, lower, size } from "@/lib/app-data/words";
import { materialUrl, workApi } from "@/lib/app-data/work";
import type { SnapshotSource } from "@/lib/work/records";
import { Failed, FileSheet, Loading, type FileAt, type Mark } from "./sheet";

const SAID = { added: "new", modified: "changed", deleted: "deleted" } as const;

/** The files of a project, by folder. Whoever knows what they look for types a part of its name. */
export function Tree({ files, label, selected, onSelect }: { files: ListedFile[]; label: string; selected: string | null; onSelect: (path: string) => void }) {
  const [wanted, setWanted] = useState(""), found = useMemo(() => findFiles(files, wanted), [files, wanted]), root = useMemo(() => treeOf(found.slice(0, MOST_FILES)), [found]);
  // A small project is open from the start. In a large one only the way to the chosen file is.
  const [toggled, setToggled] = useState<Record<string, boolean>>({}), all = Boolean(wanted.trim()) || files.length <= 30, way = useMemo(() => new Set(selected ? above(selected) : []), [selected]);
  const isOpen = (folder: Folder) => toggled[folder.path] ?? (all || way.has(folder.path));
  const rows = (folder: Folder, depth: number): ReactNode => <ul>
    {folder.folders.map(each => <li key={each.path}><button type="button" className="tree-folder" aria-expanded={isOpen(each)} style={{ paddingLeft: 10 + depth * 15 }} onClick={() => setToggled(from => ({ ...from, [each.path]: !isOpen(each) }))}><svg width="9" height="9" viewBox="0 0 9 9" aria-hidden="true"><path d="M2.500 1L6 4.500L2.500 8" /></svg><span>{each.name}</span><small>{each.count}</small></button>{isOpen(each) && rows(each, depth + 1)}</li>)}
    {folder.files.map(file => <li key={file.path}><button type="button" aria-current={file.path === selected || undefined} data-change={file.change} title={file.path} style={{ paddingLeft: 10 + depth * 15 }} onClick={() => onSelect(file.path)}><i aria-hidden="true" /><span>{file.path.slice(file.path.lastIndexOf("/") + 1)}</span><small>{file.change ? SAID[file.change] : size(file.sizeBytes)}</small></button></li>)}
  </ul>;
  return (
    <nav className="tree" aria-label={label}>
      {files.length > 12 && <input type="search" aria-label={`Find a file in ${label}`} placeholder="Find a file" value={wanted} onChange={event => { setWanted(event.target.value); setToggled({}); }} />}
      {found.length ? rows(root, 0) : <p className="small">No file has this in its name.</p>}
      {found.length > MOST_FILES && <p className="small">These are the first {MOST_FILES.toLocaleString("en-GB")} of {found.length.toLocaleString("en-GB")} files. Type a part of the name to find the others.</p>}
    </nav>
  );
}

/** Neither text nor a picture that can be shown. */
export const isPacked = (name: string) => /\.(tar|gz|tgz|zip|7z|bz2|xz|zst|gif|pdf|parquet|sqlite|docx|xlsx|pptx|woff2?)$/i.test(name);
/** One file on paper, with its name, its size and the way to keep it. */
export function Shown({ file, title = file.name, note, still, code, mark, children }: { file: FileAt; title?: string; note?: ReactNode; /** It cannot be downloaded. */ still?: boolean; /** Its lines reach the edges of the paper. */ code?: boolean; mark?: Mark; children?: ReactNode }) {
  const packed = isPacked(file.name);
  return (
    <div className="sheet shown" data-picture={isPicture(file.name) || undefined} data-code={(code && !isPicture(file.name)) || undefined} role="region" aria-label={title} tabIndex={0}>
      <header className="shown-head"><strong>{title}</strong><span>{size(file.sizeBytes)}</span>{!still && <a className="inline" href={file.url} download={file.name.split("/").at(-1)}>Download</a>}</header>
      {children ?? (packed ? <p className="sheet-note">This kind of file cannot be shown here. Download it to open it.</p> : <FileSheet file={file} mark={mark} />)}
      {note && <p className="sheet-note">{note}</p>}
    </div>
  );
}

/** Where a project comes from, and how sure that is. */
export function SourceNote({ source }: { source: SnapshotSource }) {
  if (source.kind === "folder") return <>The sponsor uploaded it as a folder.</>;
  if (source.kind === "accepted") return <>It is the accepted work of an earlier agreement, put together by Vector.</>;
  const commit = <code title={source.commit}>{source.commit.slice(0, 12)}</code>, place = source.url ? <a className="inline" href={source.url} target="_blank" rel="noreferrer noopener">{source.url.replace(/^https:\/\//, "")}</a> : null, left = source.omitted ?? [];
  return <>{source.kind === "github" ? <>Vector took it from {place}, commit {commit}{source.onDefaultBranch ? ", which is on its main branch." : ". Vector could not confirm that this commit is on the main branch."}</> : <>The sponsor uploaded it and says that it is commit {commit}{place && <> of {place}</>}.</>}{left.length > 0 && ` Links and submodules are left out: ${left.slice(0, 5).join(", ")}${left.length > 5 ? ` and ${left.length - 5} more` : ""}.`}</>;
}

/** What the work starts from: single files and at most one project, read in place. `passed` names what is accepted work of an earlier agreement. */
export function Materials({ taskId, materials, passed = [] }: { taskId: string; materials: Material[]; passed?: string[] }) {
  // A project comes first, because the work happens in it.
  const list = useMemo(() => [...materials].sort((a, b) => Number(Boolean(b.repository)) - Number(Boolean(a.repository))), [materials]), [chosen, setChosen] = useState<string | null>(null), [path, setPath] = useState<string | null>(null);
  const shown = list.find(item => item.id === chosen) ?? list[0], project = shown?.repository ? shown : null, tree = useLive(project && `tree:${taskId}/${project.id}`, () => workApi.tree(taskId, project!.id), { fresh: Infinity });
  if (!shown) return null;
  const file = tree.data ? tree.data.files.find(item => item.path === (path ?? firstFile(tree.data!.files))) : undefined;
  return (
    <div className="files" data-project={project ? true : undefined}>
      <div>
        <ul aria-label="Files">{list.map(item => <li key={item.id}><button type="button" aria-pressed={item === shown} onClick={() => { setChosen(item.id); setPath(null); }}><strong>{item.name}</strong><small>{item.repository ? `A project with ${lower(count(item.repository.fileCount, "file"))}, ${size(item.repository.contentBytes)}` : size(item.sizeBytes)}</small></button></li>)}</ul>
        {project && tree.data && <Tree files={tree.data.files} label={project.name} selected={file?.path ?? null} onSelect={setPath} />}
      </div>
      <div>
        {project && <p className="files-from"><SourceNote source={project.repository!.source} /> <a className="inline" href={materialUrl(taskId, project.id)} download={`${project.name}.tar`}>Download all of it</a></p>}
        {!project ? <Shown key={shown.id} file={{ url: materialUrl(taskId, shown.id), name: shown.name, sizeBytes: shown.sizeBytes, format: shown.format ?? undefined }} note={passed.includes(shown.name) ? "This is the accepted work of an earlier agreement, byte for byte." : undefined} />
          : file ? <Shown key={file.path} file={{ url: materialUrl(taskId, project.id, file.path), name: file.path, sizeBytes: file.sizeBytes }} /> : tree.error ? <div className="sheet"><Failed error={tree.error} again={tree.again} /></div> : <div className="sheet">{tree.data ? <p className="sheet-note">This project is empty.</p> : <Loading />}</div>}
      </div>
    </div>
  );
}
