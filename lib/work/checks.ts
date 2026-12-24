/** What the criteria that run commands need from a task: rules at commitment, and the files for the worker. */
import type { PoolClient } from "pg";
import type { CommittedCriterion } from "../verification/engine.ts";
import { CHECK_TREE_BYTES, type SandboxProfile } from "../verification/profile.ts";
import { checkNeeds, createdPaths, type CheckMaterials, type DeliveredTree } from "../verification/repository.ts";
import { objectStore } from "../storage/store.ts";
import type { ChangeSummary, TreeEntry } from "./changes.ts";
import { FILES_PREFIX } from "./changes.ts";
import { baseTree, resultArchive, snapshotFiles } from "./deliver.ts";
import type { Material } from "./records.ts";
import { comparePaths, treeChecker } from "./tar.ts";

/** The images an agreement's checks run in, by environment name. Throws when this deployment does not offer one. */
export function checkImages(criteria: CommittedCriterion[], profile: SandboxProfile | null): Record<string, string> {
  const images: Record<string, string> = {};
  for (const criterion of criteria) for (const name of checkNeeds(criterion)?.environments ?? []) {
    const image = profile?.environments?.[name];
    if (!image) throw new Error(`Criterion ${criterion.id}: this deployment does not offer the environment ${name}.${Object.keys(profile?.environments ?? {}).length ? ` Choose from ${Object.keys(profile!.environments!).join(", ")}.` : ""}`);
    images[name] = image;
  }
  return images;
}

/** One submission occupies a sandbox for at most this long. */
const CHECK_TOTAL_SECONDS = 2 * 3600;

/** What is wrong with the checks of an agreement, given the task's files, or null. */
export async function checksProblem(client: PoolClient, taskId: string, criteria: CommittedCriterion[], deliverables: { name: string; format: string }[], materials: Material[]): Promise<string | null> {
  let files: TreeEntry[] | null = null;
  const seconds = criteria.reduce((sum, criterion) => sum + (checkNeeds(criterion)?.seconds ?? 0), 0);
  if (seconds > CHECK_TOTAL_SECONDS) return `Together, the checks of one submission could take ${Math.ceil(seconds / 60)} minutes. Lower their time limits to ${CHECK_TOTAL_SECONDS / 60} minutes in total. A scorer counts once more for its example.`;
  for (const criterion of criteria) {
    const needs = checkNeeds(criterion);
    if (!needs) continue;
    const problem = (message: string) => `Criterion ${criterion.id}: ${message}`;
    const changes = deliverables.find(item => item.name === criterion.deliverable)?.format === "change-set";
    if (needs.runsSubmission !== changes) return problem(changes ? "give the command that produces the output to score, as run." : "run applies only to repository changes. Leave it out to score the deliverable itself.");
    let bytes = 0;
    for (const name of needs.dependencies) {
      const material = materials.find(item => item.kind === "file" && item.name === name);
      if (!material) return problem(`${name} is not among the task's files. Attach the archive, or remove it from the dependencies.`);
      bytes += material.sizeBytes;
    }
    if (!needs.runsSubmission) continue;
    files ??= (await baseTree(client, taskId))?.files ?? [];
    bytes += files.reduce((sum, file) => sum + file.sizeBytes, 0);
    if (bytes > CHECK_TREE_BYTES) return problem(`the repository and its dependencies are larger than the ${CHECK_TREE_BYTES / 1024 / 1024} MiB that can be checked automatically.`);
    const accept = treeChecker();
    try { for (const path of [...new Set([...files.map(file => file.path), ...needs.tests.map(item => item.path)])].sort(comparePaths)) accept(path); }
    catch (error) { return problem(`the added test files do not fit the repository: ${(error as Error).message}`); }
  }
  return null;
}

/** The archives a task's checks unpack beside the repository. */
export async function checkDependencies(client: PoolClient, taskId: string, criteria: CommittedCriterion[], committed: Material[]): Promise<CheckMaterials["dependencies"]> {
  const names = [...new Set(criteria.flatMap(criterion => checkNeeds(criterion)?.dependencies ?? []))];
  const { rows } = names.length ? await client.query<{ name: string; sha256: string }>("SELECT name, object_sha256 AS sha256 FROM vector_task_materials WHERE task_id = $1 AND kind = 'file' AND name = ANY($2)", [taskId, names]) : { rows: [] };
  return new Map(names.map(name => {
    const stored = rows.find(row => row.name === name);
    if (!stored || committed.find(item => item.kind === "file" && item.name === name)?.sha256 !== stored.sha256) throw Object.assign(new Error(`The committed file ${name} is missing or does not match the manifest.`), { code: "input-integrity" });
    return [name, { sha256: stored.sha256, open: () => objectStore().read(stored.sha256) }];
  }));
}

/**
 * The task's repository as the sponsor attached it, for the setup check. All of it counts as created: packages that share a
 * folder with the repository are refused, because a delivery could then add files beside them.
 */
export async function originalTree(client: PoolClient, taskId: string): Promise<DeliveredTree | null> {
  const base = await baseTree(client, taskId);
  return base && { digest: base.digest, sizeBytes: base.files.reduce((sum, file) => sum + file.sizeBytes, 0), changed: [], created: createdPaths([], base.files.map(file => file.path)), growth: 0, open: () => objectStore().read(base.sha256) };
}

/** The task's repository with a stored change set applied. */
export async function deliveredTree(client: PoolClient, taskId: string, artifact: { snapshotId: string; sha256: string; change: ChangeSummary }): Promise<DeliveredTree> {
  const [archive, files] = [await resultArchive(client, taskId, { snapshotId: artifact.snapshotId, digest: artifact.sha256, change: artifact.change }), await snapshotFiles(client, artifact.snapshotId)];
  const written = files.filter(file => file.path.startsWith(FILES_PREFIX)).map(file => file.path.slice(FILES_PREFIX.length));
  return { digest: artifact.change.resultTree, sizeBytes: archive.sizeBytes, growth: archive.growth, open: archive.open, created: createdPaths(archive.original, written), changed: [...artifact.change.deleted, ...written] };
}
