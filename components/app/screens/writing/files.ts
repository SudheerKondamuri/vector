import { vectorApi } from "@/lib/app-data/client";
import type { Keeper, Tell } from "@/lib/app-data/keeper";
import type { SponsoredTaskDetail } from "@/lib/app-data/types";
import { archiveBlob, readFolder, uploadBlob, workApi } from "@/lib/app-data/work";
import { canHide, nameOf, textOf } from "@/lib/app-data/writing";

/** The files of a draft. Text up to 1 MB is stored where the checks can read it, everything else where it can be large. */
export type Input = SponsoredTaskDetail["inputs"][number];
type Task = SponsoredTaskDetail;

const send = (blob: Blob, tell: Tell) => uploadBlob(blob, (step, share) => tell(step === "reading" ? "Reading it" : "Sending it", share));
/** Two files cannot have one name, so a file that comes again takes the place of the one before. */
async function without(task: Task, name: string): Promise<Task> {
  const input = task.inputs.find(item => item.name === name), other = task.materials.find(item => item.kind !== "repository" && item.name === name);
  return input ? (await vectorApi.removeTaskInput(task.id, task.revision, input.id)).task : other ? (await vectorApi.detachMaterial(task.id, task.revision, other.id)).task : task;
}
const attach = async (task: Task, { name, format }: Pick<Input, "name" | "format">, content: Uint8Array, hidden: boolean) => (await vectorApi.attachTaskInput(task.id, task.revision, { name, format, content, hidden })).task;

/** Adds one file. `hidden`: only the checks may read it. Returns its name in the agreement, or null when it did not arrive. */
export async function addFile(keeper: Keeper, file: File, hidden = false): Promise<string | null> {
  const name = nameOf(file.name) || "file", before = keeper.get().task?.inputs.find(item => item.name === name), back = hidden || before?.visibility === "hidden";
  const done = await keeper.add(name, async tell => {
    if (back && !canHide(name, file.size)) throw new Error(`${name} cannot be kept back. Only the checks would read it, and they read text up to 1 MB.`);
    return canHide(name, file.size) ? { content: new Uint8Array(await file.arrayBuffer()) } : { upload: await send(file, tell) };
  }, async (task, made) => {
    const next = await without(task, name);
    return made.content ? attach(next, { name, format: textOf(name)! }, made.content, back) : (await vectorApi.attachMaterial(next.id, next.revision, { kind: "file", name, uploadId: made.upload! })).task;
  });
  return done ? name : null;
}
export async function addFiles(keeper: Keeper, files: File[]) { for (const file of files) if (!await addFile(keeper, file)) return; }

/** Says who gets a file. What is stored never changes, so it is stored again, and stays as it was if that does not work. */
export const giveTo = (keeper: Keeper, input: Input, hidden: boolean) => keeper.add(input.name, () => vectorApi.readTaskInput(keeper.get().task!.id, input.id), async (task, content) => {
  const next = await without(task, input.name);
  try { return await attach(next, input, content, hidden); }
  catch (failure) { await attach(next, input, content, input.visibility === "hidden").catch(() => undefined); throw failure; }
});
export const dropFile = (keeper: Keeper, name: string) => keeper.add(name, async tell => tell("Removing it"), task => without(task, name));

/** Where a project comes from. */
export type Origin = { github: string; at: string } | { folder: File[] } | { archive: File };
export const PROJECT = "The project";
/** The files of a project as they are now. `left`: what was not taken along. Null when it did not arrive. */
export async function addProject(keeper: Keeper, from: Origin): Promise<{ left: string[] } | null> {
  let left: string[] = [];
  const done = await keeper.add(PROJECT, async tell => {
    if ("github" in from) {
      tell("Copying it from GitHub");
      return { name: from.github.trim().replace(/\/+$/, "").replace(/\.git$/, "").split("/").at(-1)!, id: (await workApi.importGithub(from.github.trim(), from.at.trim())).snapshot.id };
    }
    let blob: Blob, name: string;
    if ("folder" in from) { const { files, skipped } = readFolder(from.folder); if (!files.length) throw new Error("There is no file in this folder that can be used."); left = skipped; blob = archiveBlob(files); name = from.folder[0].webkitRelativePath.split("/")[0]; }
    else { blob = from.archive; name = from.archive.name.replace(/\.tar$/, ""); }
    const upload = await send(blob, tell);
    tell("Checking it");
    return { name, id: (await workApi.snapshot(upload)).snapshot.id };
  }, async (task, { name, id }) => {
    const before = task.materials.find(item => item.kind === "repository"), next = before ? (await vectorApi.detachMaterial(task.id, task.revision, before.id)).task : task;
    return (await vectorApi.attachMaterial(next.id, next.revision, { kind: "repository", name: name.replace(/[^A-Za-z0-9 ._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 100) || "project", snapshotId: id })).task;
  });
  return done ? { left } : null;
}
export const dropProject = (keeper: Keeper) => keeper.add(PROJECT, async tell => tell("Removing it"), async task => { const found = task.materials.find(item => item.kind === "repository"); return found ? (await vectorApi.detachMaterial(task.id, task.revision, found.id)).task : task; });
