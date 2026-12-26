/** Runs an agreement's repository checks on this machine, exactly as the verifier does: before submitting, and in replay. */
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Launcher } from "../lib/verification/launcher.ts";
import { checkNeeds, createdPaths, evaluateCheck, protectedChanges, type CheckMaterials, type DeliveredTree } from "../lib/verification/repository.ts";
import type { CriterionResult } from "../lib/verification/engine.ts";
import { applyChange, CHANGE_FILE, FILES_PREFIX, parseChangeDocument, type ChangedFile, type TreeEntry } from "../lib/work/changes.ts";
import { readSnapshot, treeDigest } from "../lib/work/snapshot.ts";
import { orderedTree, writeArchive, type TreeFile } from "../lib/work/tar.ts";
import { CliError } from "./errors.ts";
import { measure } from "./transfer.ts";
import type { SourceTree } from "./tree.ts";

export interface CheckManifest {
  criteria: { id: string; method: string; deliverable: string; config?: unknown }[];
  inputs: { name: string; visibility?: string }[];
  materials?: { kind: string; name: string; sha256: string; repository?: { treeDigest: string } }[];
  verification?: { environment: { checks?: { images: Record<string, string> } } };
}
export const checked = (manifest: CheckManifest) => manifest.criteria.filter(checkNeeds);

/** What a check runs and forbids, for the brief. The commands are the sponsor's text. */
export function checkTerms(criterion: CheckManifest["criteria"][number]) {
  const needs = checkNeeds(criterion);
  if (!needs) return null;
  const config = criterion.config as { timeoutSeconds?: number; commands?: string[]; build?: string; cases?: { command: string }[]; run?: { command: string }; scorer?: { command: string } };
  const commands = [...new Set([...(config.commands ?? []), ...(config.build ? [config.build] : []), ...(config.cases ?? []).map(item => item.command), ...(config.run ? [config.run.command] : [])])];
  return { commands, scorer: config.scorer?.command ?? null, seconds: config.timeoutSeconds ?? 300, environments: needs.environments, protected: needs.protected, packages: needs.dependencies };
}

/** Changes to paths the agreement protects. Such a delivery fails its checks, so it is worth knowing before. */
export function protectedProblems(manifest: CheckManifest, changes: ChangedFile[]) {
  const touched = protectedChanges(changes.map(item => item.path), checked(manifest).flatMap(item => checkNeeds(item)!.protected));
  return touched.length ? [`These files are protected by the agreement, and changing them fails the checks: ${touched.slice(0, 10).join(", ")}.`] : [];
}

const effect = (original: string[], changes: ChangedFile[]) => ({ changed: changes.map(item => item.path), created: createdPaths(original, changes.filter(item => item.after).map(item => item.path)),
  growth: changes.reduce((sum, item) => sum + (item.after?.sizeBytes ?? 0) - (item.before?.sizeBytes ?? 0), 0) });

/** The repository as it would be delivered. */
export async function sourceTree(tree: SourceTree, original: string[], entries: TreeEntry[], changes: ChangedFile[]): Promise<DeliveredTree> {
  return { digest: treeDigest(entries), sizeBytes: entries.reduce((sum, file) => sum + file.sizeBytes, 0), ...effect(original, changes), open: async () => Readable.from(writeArchive(tree.files, file => file.content())) };
}

/** The delivered repository, rebuilt from the two archives anyone who may see the submission can download. */
export async function archivedTree(base: string, changes: string, expected: { treeDigest: string; sha256: string }): Promise<DeliveredTree> {
  if ((await measure(changes)).sha256 !== expected.sha256) throw new CliError("evidence_mismatch", `${changes} is not the change set this evidence is about.`, 7);
  try {
    const [original, delivered] = [await readSnapshot(createReadStream(base)), await readSnapshot(createReadStream(changes))];
    if (original.treeDigest !== expected.treeDigest) throw new CliError("evidence_mismatch", `${base} is not the repository the agreement committed.`, 7);
    const slice = (path: string, file: { offset: number; sizeBytes: number }) => file.sizeBytes ? createReadStream(path, { start: file.offset, end: file.offset + file.sizeBytes - 1 }) : Readable.from([]);
    const parts: Buffer[] = [];
    for await (const part of slice(changes, delivered.files.find(file => file.path === CHANGE_FILE)!)) parts.push(part as Buffer);
    const { tree, changes: list } = applyChange(original.files, original.treeDigest, parseChangeDocument(Buffer.concat(parts).toString("utf8")), delivered.files);
    const [old, next] = [new Map(original.files.map(file => [file.path, file])), new Map(delivered.files.map(file => [file.path, file]))];
    const content = (file: TreeFile) => { const change = next.get(FILES_PREFIX + file.path); return change ? slice(changes, change) : slice(base, old.get(file.path)!); };
    return { digest: treeDigest(tree), sizeBytes: tree.reduce((sum, file) => sum + file.sizeBytes, 0), ...effect(original.files.map(file => file.path), list), open: async () => Readable.from(writeArchive(orderedTree(tree), content)) };
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("invalid_file", `The archives could not be read: ${(error as Error).message}`);
  }
}

/** The committed archives among `files`, matched by digest. */
export async function localDependencies(manifest: CheckManifest, files: string[]): Promise<CheckMaterials["dependencies"]> {
  const found = new Map<string, string>();
  for (const path of files) found.set((await measure(path)).sha256, path);
  return new Map((manifest.materials ?? []).filter(item => item.kind === "file" && found.has(item.sha256)).map(item => [item.name, { sha256: item.sha256, open: async () => createReadStream(found.get(item.sha256)!) }]));
}

export interface LocalChecks { results: CriterionResult[]; logs: string[]; notChecked: { criterion: string; reason: string }[] }
/** Runs the committed checks on a workspace. Checks that use hidden material cannot run here. */
export async function runChecks(directory: string, manifest: CheckManifest, tree: DeliveredTree | null, launcher: Launcher): Promise<LocalChecks> {
  const outcome: LocalChecks = { results: [], logs: [], notChecked: [] };
  const names = [...new Set(checked(manifest).flatMap(item => checkNeeds(item)!.dependencies))];
  const dependencies = await localDependencies(manifest, names.map(name => join(directory, "materials", name)));
  const { adapter } = await import("../lib/verification/adapters.ts");
  for (const criterion of checked(manifest)) {
    const definition = adapter(criterion.method);
    const wanted = definition.inputNames?.(definition.config(criterion.config)) ?? [];
    if (wanted.some(name => manifest.inputs.find(item => item.name === name)?.visibility === "hidden")) { outcome.notChecked.push({ criterion: criterion.id, reason: "It uses hidden evaluation material." }); continue; }
    const inputs = new Map(await Promise.all(wanted.map(async name => [name, await readFile(join(directory, "inputs", name))] as const)));
    const content = tree && checkNeeds(criterion)!.runsSubmission ? undefined : await readFile(join(directory, "deliverables", criterion.deliverable));
    const { result, logs } = await evaluateCheck(criterion, { artifactHash: tree?.digest ?? "", ...(tree ? { tree } : {}), ...(content ? { content } : {}) }, { inputs, dependencies, images: manifest.verification?.environment.checks?.images ?? {} }, launcher);
    outcome.results.push(result);
    outcome.logs.push(...logs);
  }
  return outcome;
}
