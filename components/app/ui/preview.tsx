import type { ReactNode } from "react";
import { readableKind } from "@/lib/app-data/aside";
import { isPicture } from "@/lib/app-data/pictures";
import type { ReviewView } from "@/lib/app-data/types";
import { artifactUrl, materialUrl } from "@/lib/app-data/work";
import { size } from "@/lib/app-data/words";
import { useChanges } from "../facts";
import { Link, type Move } from "../route";
import { Change, Failed, FileSheet, Loading } from "./sheet";

export type Files = ReviewView["deliveries"][string];
/** The file that shows best what somebody delivered: a picture, else a text or a table, else the first. */
export const bestOf = (files: Files) => files.find(file => isPicture(file.name)) ?? files.find(file => file.change || readableKind(file.name, file.format)) ?? files[0];

/** A small sheet on which a delivery can be recognised. It leads to the whole of it. */
export function Preview({ taskId, id, files, to, move = "open", label }: { taskId: string; id: string; files: Files | undefined; to: string; move?: Move; label: string }) {
  const file = files && bestOf(files);
  if (!files) return <Paper to={to} move={move} label={label}><Loading lines={7} /></Paper>;
  if (!file) return <Paper to={to} move={move} label={label}><p className="sheet-note">The files cannot be shown here.</p></Paper>;
  if (file.change) return <Changed taskId={taskId} id={id} name={file.name} to={to} move={move} label={label} />;
  const at = { url: artifactUrl(id, file.name), name: file.name, sizeBytes: file.sizeBytes, format: file.format };
  if (isPicture(file.name)) return <Link to={to} move={move} className="print" data-fly={`work@${id}`} aria-label={label}><FileSheet file={at} still alt="" /></Link>;
  if (!readableKind(file.name, file.format)) return <Paper to={to} move={move} label={label}><h3>{file.name}</h3><p className="sheet-note">{size(file.sizeBytes)}{files.length > 1 && `, and ${files.length - 1} more`}</p></Paper>;
  return <Paper to={to} move={move} label={label}><FileSheet file={at} still /></Paper>;
}
function Changed({ taskId, id, name, to, move, label }: { taskId: string; id: string; name: string; to: string; move: Move; label: string }) {
  const { data, error, again } = useChanges(id, name), first = data?.files[0];
  if (!data) return <Paper to={to} move={move} label={label}>{error ? <Failed error={error} again={again} still /> : <Loading lines={7} />}</Paper>;
  if (!first) return <Paper to={to} move={move} label={label}><p className="sheet-note">Nothing was changed.</p></Paper>;
  return <Link to={to} move={move} className="sheet page page-code" aria-label={label}><h3>{first.path}</h3><Change path={first.path} still
    before={first.before && { url: materialUrl(taskId, data.repositoryId, first.path), sizeBytes: first.before.sizeBytes, mode: first.before.mode }} after={first.after && { url: artifactUrl(id, name, { path: first.path }), sizeBytes: first.after.sizeBytes, mode: first.after.mode }} /></Link>;
}
export const Paper = ({ to, move = "open", label, wide, says, children }: { to: string; move?: Move; label?: string; wide?: boolean; says?: boolean; children: ReactNode }) =>
  <Link to={to} move={move} className={`sheet page${wide ? " page-wide" : ""}${says ? " page-says" : ""}`} aria-label={label}>{children}</Link>;
