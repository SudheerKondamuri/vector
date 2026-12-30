/**
 * The setup check: before an agreement is committed, the task's own checks run on the original repository, in the same
 * sandbox and by the same code as they will for submissions. It finds environments that lack a program, archives that do not
 * fit, scorers that do not work, and tasks that are already solved. It cannot tell whether a task can be solved.
 */
import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AgreementDraft } from "../competitive/types.ts";
import { canonicalJson } from "../platform/canonical.ts";
import { adapter, type RepositoryTestsConfig, type ScoreConfig } from "../verification/adapters.ts";
import { inputsFor, type CommittedCriterion, type CriterionResult } from "../verification/engine.ts";
import type { Launcher } from "../verification/launcher.ts";
import type { SandboxProfile } from "../verification/profile.ts";
import { checkNeeds, evaluateCheck, type CheckMaterials, type CheckSubject } from "../verification/repository.ts";
import { checkDependencies, checkImages, originalTree } from "./checks.ts";
import { materialList } from "./records.ts";

export interface SetupOutcome { status: "passed" | "failed" | "execution-error"; summary: string; metric?: number; code?: string;
  /** Exit code of the command that failed. */
  exit?: number;
  /** A program or package that the output says is missing. */
  missing?: { kind: "program" | "package"; name: string };
  /** A path that both the repository and a dependency archive contain. */
  refused?: string;
  /** A committed limit was reached. */
  limit?: boolean }
export interface SetupResult { criterion: string;
  /** Protected paths that the repository does not have. */
  absent?: string[];
  /** The check on the original repository. */
  baseline?: SetupOutcome;
  /** The scorer on its own example. */
  example?: SetupOutcome }
export interface SetupCheck {
  /** `needed`: these checks have not been tried as they are now. */
  state: "needed" | "queued" | "running" | "done";
  requestedAt: string | null;
  finishedAt: string | null;
  results: SetupResult[];
  /** Why the agreement cannot be committed like this. */
  problems: string[];
  /** What the sponsor should look at before committing. */
  notices: string[];
  logs: string[];
}

export const SETUP_ATTEMPTS = 3;
type Criteria = NonNullable<AgreementDraft["criteria"]>;
/** The checks that run commands. One whose settings are still being written cannot run yet. */
const runs = (criteria: Criteria): CommittedCriterion[] => criteria.filter(item => !item.unfinished && checkNeeds(item));

/**
 * What a setup check of this draft covers, or null when no check runs commands. The digest changes with everything that can
 * change the result, and with nothing else. Throws when this deployment does not offer an environment.
 */
export async function setupPlan(client: PoolClient, taskId: string, draft: AgreementDraft, profile: SandboxProfile | null) {
  const criteria = runs(draft.criteria ?? []);
  if (!criteria.length) return null;
  const images = checkImages(criteria, profile);
  const used = new Set(criteria.flatMap(item => checkNeeds(item)!.dependencies));
  const materials = await materialList(client, taskId);
  const { rows: inputs } = await client.query<{ name: string; digest: string }>(`SELECT name, digest FROM vector_competitive_inputs
    WHERE task_id = $1 AND name = ANY($2) ORDER BY name COLLATE "C"`, [taskId, inputsFor(criteria)]);
  const configuration = createHash("sha256").update(canonicalJson({
    criteria: criteria.map(({ id, method, config }) => ({ id, method, config: adapter(method).config(config) })), images,
    repository: materials.find(item => item.repository)?.repository!.treeDigest ?? null,
    dependencies: Object.fromEntries(materials.filter(item => used.has(item.name)).map(item => [item.name, item.sha256])),
    inputs: Object.fromEntries(inputs.map(item => [item.name, item.digest])),
  })).digest("hex");
  return { configuration, criteria, images, materials };
}

const label = (id: string) => `Check "${id}"`;
const MANIFESTS: [RegExp, string][] = [[/\b(?:npm|npx|pnpm|yarn|bun)\b/, "package.json"], [/\bmake\b/, "Makefile"]];

/** What code that deceives the tests does not pass: a person, a harness of our own, or an answer that never enters its sandbox. */
const BEYOND_TESTS = ["sponsor-review@1", "node-test@1", "program-output@1", "score@1", "output-match@1"];

/** What the results mean for committing this draft. */
export function judgeSetup(draft: AgreementDraft, results: SetupResult[]): Pick<SetupCheck, "problems" | "notices"> {
  const [problems, notices]: [string[], string[]] = [[], []];
  const all = draft.criteria ?? [], criteria = all.filter(item => !item.unfinished);
  // Only a result shows that a check works.
  for (const { id, method } of criteria) if (adapter(method).check && !results.some(item => item.criterion === id && (item.baseline || item.example))) problems.push(`${label(id)} was not run, because the worker stopped. Run the setup check again.`);
  for (const { criterion: id, absent, baseline, example } of results) {
    if (absent) notices.push(`${label(id)}: the repository has no ${absent.join(", ")}. Protecting a path that does not exist means that nobody may add it. Check the spelling if you meant an existing one.`);
    if (baseline?.status === "execution-error") problems.push(baseline.code === "evaluator-material" || baseline.code === "input-integrity"
      ? `${label(id)}: ${baseline.summary}` : `${label(id)} could not be run: ${baseline.summary} Run the setup check again.`);
    else if (baseline?.refused) problems.push(`${label(id)}: a dependency archive and the repository both contain ${baseline.refused}. Packages need a folder of their own, such as node_modules.`);
    else if (baseline?.exit === 127 && baseline.missing?.kind === "program") problems.push(`${label(id)}: its environment has no program called ${baseline.missing.name}. Choose another environment, or attach the program in a dependency archive.`);
    else if (baseline?.exit === 126 || baseline?.exit === 127) notices.push(`${label(id)}: a command does not exist or cannot be executed. That is right only if the work is to add it.`);
    else if (baseline?.missing) notices.push(`${label(id)}: the output says that ${baseline.missing.name} is missing. Checks run without a network, so unless the work is to add it, attach it in a dependency archive.`);
    else if (baseline?.limit) notices.push(`${label(id)} reached a limit on the original repository. ${baseline.summary} Unless the work is to change that, allow more time or make the check smaller.`);
    if (example && example.status !== "passed") problems.push(example.status === "execution-error" && example.code !== "evaluator-material"
      ? `${label(id)}: the scorer could not be run: ${example.summary} Run the setup check again.` : `${label(id)}: the scorer does not accept its own example output. ${example.summary}`);
  }
  const tried = results.filter(item => item.baseline);
  const selection = draft.selection;
  if (tried.length && tried.every(item => item.baseline!.status === "passed")) {
    const measured = selection?.method === "best-measured" ? tried.find(item => item.criterion === selection.metric)?.baseline?.metric : undefined;
    if (selection?.method === "first-valid" && tried.length === all.length) {
      problems.push("Every check already passes on the original repository, so the first submission would win whatever it changes. Add a check that fails until the work is done, or a criterion that a person judges.");
    } else if (measured !== undefined) {
      notices.push(`The original repository already qualifies with ${measured}. Set a limit that it does not reach, so that only better results qualify.`);
    } else notices.push("The original repository already passes its automatic checks. They can show that nothing broke, but not that the work was done.");
  }
  for (const criterion of criteria.filter(item => item.method === "repository-tests@1")) {
    const { commands, protected: guarded = [], tests } = adapter(criterion.method).config(criterion.config) as RepositoryTestsConfig;
    if (!guarded.length && !tests) notices.push(`${label(criterion.id)}: participants may change every file, including the tests. Protect the tests, or attach test files that are added after the changes.`);
    else for (const [tool, manifest] of MANIFESTS) {
      if (commands.some(command => tool.test(command)) && !guarded.includes(manifest)) notices.push(`${label(criterion.id)}: ${manifest} decides what its commands do, and participants may change it. Protect it if the work does not need to.`);
    }
  }
  if (criteria.some(item => item.method === "repository-tests@1") && selection?.method !== "sponsor-choice" && !criteria.some(item => BEYOND_TESTS.includes(item.method))) {
    notices.push("Only tests decide who is paid. They run in one sandbox with the delivered code, which could end the test program early, and that looks like success. Add a check that compares the program's output or scores it, or a criterion that a person judges.");
  }
  return { problems, notices };
}

interface Row { id: string; status: "queued" | "running" | "done"; requestedAt: Date; finishedAt: Date | null; results: SetupResult[] | null; logs: string[] | null }
/** The latest check of exactly this configuration. */
export async function setupState(client: PoolClient, taskId: string, draft: AgreementDraft, configuration: string): Promise<SetupCheck> {
  const { rows: [row] } = await client.query<Row>(`SELECT id, status, requested_at AS "requestedAt", finished_at AS "finishedAt", results, logs FROM vector_setup_checks
    WHERE task_id = $1 AND configuration = $2 AND status <> 'superseded' ORDER BY requested_at DESC LIMIT 1`, [taskId, configuration]);
  const { problems, notices } = judgeSetup(draft, row?.results ?? []);
  return { state: row?.status ?? "needed", requestedAt: row?.requestedAt.toISOString() ?? null, finishedAt: row?.finishedAt?.toISOString() ?? null,
    results: row?.results ?? [], logs: row?.logs ?? [], problems: row?.status === "done" ? problems : [], notices };
}

/** What a committed agreement says about the original repository: each check's result, and its score where it is one. */
export function sealedBaseline(criteria: Criteria, setup: SetupCheck) {
  return { finishedAt: setup.finishedAt!, results: setup.results.flatMap(({ criterion, baseline }) => baseline ? [{ criterion, status: baseline.status as "passed" | "failed",
    ...(baseline.metric !== undefined && criteria.find(item => item.id === criterion)?.method === "score@1" ? { score: baseline.metric } : {}) }] : []) };
}

const PROGRAM = /(?:^|[\s:])([\w.+@-]+): (?:command )?not found\s*$/;
const PACKAGE = /No module named '?([\w.]+)|Cannot find (?:module|package) '([^'./][^']*)'|no required module provides package ([^\s;:]+)|cannot find module providing package ([^\s;:]+)/;
type Details = { exit?: number; refused?: string; commands?: { exit: number }[]; cases?: { exit?: number }[] };

/** A check's result, with what the sponsor needs to know about why it failed. */
export function setupOutcome(result: CriterionResult, logs: string[]): SetupOutcome {
  const details = (result.details ?? {}) as Details;
  const exit = details.exit ?? details.commands?.at(-1)?.exit ?? details.cases?.find(item => item.exit)?.exit;
  const find = (pattern: RegExp) => { for (const line of logs) { const match = pattern.exec(line); if (match) return match.slice(1).find(Boolean); } return undefined; };
  const program = exit === 127 ? find(PROGRAM) : undefined;
  const missing = program ? { kind: "program" as const, name: program } : result.status === "failed" && find(PACKAGE) ? { kind: "package" as const, name: find(PACKAGE)! } : undefined;
  return { status: result.status as SetupOutcome["status"], summary: (result.summary ?? "").replace(" The submission is not at fault.", ""),
    ...(result.metric === undefined ? {} : { metric: result.metric }), ...(result.status === "execution-error" && result.code ? { code: result.code } : {}),
    ...(result.status === "failed" ? { ...(exit ? { exit } : {}), ...(missing ? { missing } : {}), ...(details.refused ? { refused: details.refused } : {}), ...(result.cause === "resource-limit" ? { limit: true } : {}) } : {}) };
}

interface Claimed { id: string; taskId: string; configuration: string; attempt: number; lease: string }

async function claim(pool: Pool, seconds: number): Promise<Claimed | null> {
  const lease = randomUUID();
  const { rows: [row] } = await pool.query<Omit<Claimed, "lease">>(`UPDATE vector_setup_checks SET status = 'running', attempt = least(attempt + 1, $3), lease_id = $1, lease_until = clock_timestamp() + make_interval(secs => $2)
    WHERE id = (SELECT id FROM vector_setup_checks WHERE status = 'queued' OR (status = 'running' AND lease_until <= clock_timestamp() AND attempt < $3)
      ORDER BY requested_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id, task_id AS "taskId", configuration, attempt`, [lease, seconds, SETUP_ATTEMPTS]);
  return row ? { ...row, lease } : null;
}

/** Ends checks whose worker stopped too often. Without results, every check counts as not run (judgeSetup), so the sponsor has to start another. */
async function abandon(pool: Pool) {
  await pool.query(`UPDATE vector_setup_checks SET status = 'done', finished_at = clock_timestamp(), lease_id = NULL, lease_until = NULL, logs = '[]', results = '[]'
    WHERE status = 'running' AND lease_until <= clock_timestamp() AND attempt >= $1`, [SETUP_ATTEMPTS]);
}

async function load(pool: Pool, check: Claimed, profile: SandboxProfile | null) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const { rows: [task] } = await client.query<{ draft: AgreementDraft }>("SELECT draft FROM vector_competitive_tasks WHERE id = $1", [check.taskId]);
    const plan = await setupPlan(client, check.taskId, task.draft, profile);
    if (plan?.configuration !== check.configuration) return null;
    const { rows } = await client.query<{ name: string; content: Buffer }>("SELECT name, content FROM vector_competitive_inputs WHERE task_id = $1 AND name = ANY($2)", [check.taskId, inputsFor(plan.criteria)]);
    const materials: CheckMaterials = { images: plan.images, inputs: new Map(rows.map(row => [row.name, row.content])), dependencies: await checkDependencies(client, check.taskId, plan.criteria, plan.materials) };
    return { criteria: plan.criteria, materials, tree: await originalTree(client, check.taskId) ?? undefined };
  } finally { await client.query("ROLLBACK").catch(() => undefined); client.release(); }
}

/** Runs at most one setup check. Returns false when there was none. */
export async function runSetupCheck(pool: Pool, { launcher, profile, leaseSeconds }: { launcher: Launcher; profile: SandboxProfile | null; leaseSeconds: number }) {
  await abandon(pool);
  const check = await claim(pool, leaseSeconds);
  if (!check) return false;
  // Ends the sandbox as soon as another request or another worker has taken this check's place.
  const lost = new AbortController();
  const timer = setInterval(() => {
    pool.query("UPDATE vector_setup_checks SET lease_until = clock_timestamp() + make_interval(secs => $3) WHERE id = $1 AND lease_id = $2 AND status = 'running'", [check.id, check.lease, leaseSeconds])
      .then(result => { if (!result.rowCount) lost.abort(); }, () => undefined);
  }, leaseSeconds * 1000 / 3);
  try {
    const context = await load(pool, check, profile);
    if (!context) {
      // The draft changed after the request, so this result could not be used.
      await pool.query("UPDATE vector_setup_checks SET status = 'superseded' WHERE id = $1 AND lease_id = $2", [check.id, check.lease]);
      return true;
    }
    const results: SetupResult[] = [];
    const logs: string[] = [];
    const attempt = async (criterion: CommittedCriterion, subject: CheckSubject) => {
      try {
        const checked = await evaluateCheck(criterion, subject, context.materials, plan => launcher(plan, lost.signal));
        logs.push(...checked.logs);
        return setupOutcome(checked.result, checked.logs);
      } catch (error) { return { status: "execution-error" as const, code: "input-integrity", summary: (error as Error).message.slice(0, 300) }; }
    };
    for (const criterion of context.criteria) {
      if (lost.signal.aborted) return true;
      const needs = checkNeeds(criterion)!;
      const absent = needs.protected.filter(path => !context.tree?.created.includes(path));
      const result: SetupResult = { criterion: criterion.id, ...(absent.length ? { absent } : {}) };
      if (needs.runsSubmission) result.baseline = await attempt(criterion, { artifactHash: context.tree?.digest ?? "", tree: context.tree });
      if (criterion.method === "score@1") {
        const { run: _run, minimum: _minimum, maximum: _maximum, ...scoring } = adapter(criterion.method).config(criterion.config) as ScoreConfig;
        logs.push(`${criterion.id}: The scorer on its own example:`);
        result.example = await attempt({ ...criterion, config: scoring }, { artifactHash: "", content: context.materials.inputs.get(scoring.scorer.example) });
      }
      results.push(result);
    }
    await pool.query(`UPDATE vector_setup_checks SET status = 'done', finished_at = clock_timestamp(), lease_id = NULL, lease_until = NULL, results = $3::jsonb, logs = $4::jsonb
      WHERE id = $1 AND lease_id = $2 AND status = 'running'`, [check.id, check.lease, JSON.stringify(results), JSON.stringify(logs)]);
    return true;
  } finally {
    clearInterval(timer);
    // A superseded check counts towards its account's limit until here, because its sandbox was still running.
    await pool.query("UPDATE vector_setup_checks SET lease_id = NULL, lease_until = NULL WHERE id = $1 AND lease_id = $2 AND status = 'superseded'", [check.id, check.lease]);
  }
}
