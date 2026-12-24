/**
 * Evaluates the criteria that run committed commands: repository-tests@1, program-output@1 and score@1. The commands run
 * through a launcher (launcher.ts); everything that decides a result happens here, outside the sandbox.
 *
 * A failed criterion is always the submission's doing: a command that exits with another code, output that differs, or a
 * committed limit it exceeded. A sandbox that fails, files that do not match their digests and a scorer that breaks leave
 * the criterion unresolved.
 */
import { createHash } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { adapter, caseMatch, runPureAdapter, type AdapterResult, type CheckNeeds, type ProgramOutputConfig, type RepositoryTestsConfig, type ScoreConfig } from "./adapters.ts";
import { causeOfCode, type CommittedCriterion, type CriterionResult } from "./engine.ts";
import { OUTPUT_BYTES, readable, type Launcher, type RunPlan, type RunReport, type StepReport } from "./launcher.ts";
import { CHECK_LIMITS, CHECK_TREE_BYTES } from "./profile.ts";
import { readSnapshot } from "../work/snapshot.ts";
import { comparePaths, writeArchive } from "../work/tar.ts";

/** The repository with the delivered changes applied. */
export interface DeliveredTree { digest: string; sizeBytes: number;
  /** Every path the delivery adds, modifies or deletes. */
  changed: string[];
  /** Files and folders of this tree that the original one does not have. */
  created: string[];
  /** Bytes this tree has more than the original one. */
  growth: number;
  open: () => Promise<Readable> }
export interface CheckSubject {
  artifactHash: string;
  tree?: DeliveredTree;
  /** A text deliverable, for a scorer that reads the deliverable itself. */
  content?: Buffer;
}
export interface CheckMaterials {
  inputs: Map<string, Buffer>;
  /** Archives among the task's files, by name. */
  dependencies: Map<string, { sha256: string; open: () => Promise<Readable> }>;
  /** Environment names of the agreement and the images they were committed with. */
  images: Record<string, string>;
}

/** The criteria this module evaluates. */
export const checkNeeds = (criterion: Pick<CommittedCriterion, "method" | "config">): CheckNeeds | null => {
  const definition = adapter(criterion.method);
  return definition.check?.(definition.config(criterion.config)) ?? null;
};

/** The files and folders that `added` files bring to a tree of `original` files. */
export function createdPaths(original: string[], added: string[]) {
  const parents = (path: string) => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"));
  const known = new Set(original.flatMap(parents));
  return [...new Set(added.flatMap(path => [...parents(path).filter(parent => !known.has(parent)), path]))];
}

/** `path` is `guard` or lies beneath it. */
const within = (path: string, guard: string) => path === guard || path.startsWith(`${guard}/`);
export const protectedChanges = (changed: string[], guards: string[]) => changed.filter(path => guards.some(guard => within(path, guard)));

/** Passes a stream on unchanged and fails at its end if it did not have the expected digest. Nothing may use the bytes before that end. */
async function* verifiedBytes(source: AsyncIterable<Buffer>, sha256: string) {
  const hash = createHash("sha256");
  for await (const chunk of source) { hash.update(chunk); yield chunk; }
  if (hash.digest("hex") !== sha256) throw new Error("a stored file does not match its digest");
}
async function* verifiedTree(source: AsyncIterable<Buffer>, digest: string) {
  const probe = new PassThrough();
  // readSnapshot reports what is wrong; a write after it stopped is not another failure.
  probe.on("error", () => undefined);
  const measured = readSnapshot(probe).then(index => index.treeDigest, (error: Error) => error);
  try {
    for await (const chunk of source) { if (!probe.write(chunk)) await Promise.race([new Promise(done => probe.once("drain", done)), measured]); yield chunk; }
    probe.end();
    if (await measured !== digest) throw new Error("the stored repository does not match its digest");
  } finally { probe.destroy(); }
}

function filesArchive(files: { path: string; content: Buffer }[]): RunPlan["archives"][number] {
  const ordered = [...files].sort((left, right) => comparePaths(left.path, right.path)).map(file => ({ ...file, mode: "644" as const, sizeBytes: file.content.length }));
  return { open: async () => Readable.from(writeArchive(ordered, async function* (file) { yield file.content; })) };
}

const tail = (step: StepReport, lines: number) => readable(Buffer.concat([step.stdout.subarray(-16_384), step.stderr.subarray(-16_384)])).split("\n").map(line => line.trimEnd()).filter(Boolean).slice(-lines);
const LIMITS = `${CHECK_LIMITS.memoryMiB} MiB of memory, including files it writes`;
/** The committed limit a run exceeded, or null. */
const exceeded = (report: Extract<RunReport, { kind: "ran" }>, seconds: number) => report.ended === "time-limit" ? `did not finish within the committed ${seconds} seconds`
  : report.ended === "memory-limit" ? `exceeded the sandbox limit of ${LIMITS}` : null;

/** Lines of output kept for one criterion. */
export const CHECK_LOG_LINES = 150;

type Outcome = { result: AdapterResult } | { code: string; message: string };

/** Evaluates one criterion. Never throws for anything the submission or the sandbox did. */
export async function evaluateCheck(criterion: CommittedCriterion, subject: CheckSubject, materials: CheckMaterials, launcher: Launcher): Promise<{ result: CriterionResult; logs: string[] }> {
  const logs: string[] = [];
  const base = { criterion: criterion.id, method: criterion.method, artifactHash: subject.artifactHash };
  const outcome = await run(criterion, subject, materials, launcher, line => logs.push(`${criterion.id}: ${line}`.slice(0, 500)));
  // The end says what went wrong, so that is what a long log keeps.
  if (logs.length > CHECK_LOG_LINES) logs.splice(0, logs.length - CHECK_LOG_LINES, `${criterion.id}: (earlier output left out)`);
  if ("result" in outcome) return { result: { ...base, ...(outcome.result.status === "failed" ? { cause: "participant-invalid" as const } : {}), ...outcome.result }, logs };
  logs.push(`${criterion.id}: ${outcome.code}: ${outcome.message}`);
  return { result: { ...base, status: "execution-error", code: outcome.code, cause: causeOfCode(outcome.code), summary: outcome.message }, logs };
}

async function run(criterion: CommittedCriterion, subject: CheckSubject, materials: CheckMaterials, launcher: Launcher, log: (line: string) => void): Promise<Outcome> {
  const definition = adapter(criterion.method);
  const config = definition.config(criterion.config) as RepositoryTestsConfig | ProgramOutputConfig | ScoreConfig;
  const needs = definition.check!(config);
  const input = (name: string) => {
    const content = materials.inputs.get(name);
    if (!content) throw new Error(`Committed input ${name} is missing from the evaluation.`);
    return content;
  };
  const failed = (summary: string, extra: Partial<AdapterResult> = {}): Outcome => ({ result: { status: "failed", summary, ...extra } });

  const blocked = (report: { kind: "no-space" } | { kind: "refused"; path: string } | { kind: "infrastructure"; code: string; message: string }): Outcome => report.kind === "infrastructure" ? report
    : report.kind === "refused" ? failed(`The delivery adds files at ${report.path}, which comes with the task's packages. Packages cannot be changed or added to.`, { details: { refused: report.path } })
    : failed(`With these changes, the repository and its packages do not fit in the ${CHECK_LIMITS.workMiB} MiB of the sandbox.`, { cause: "resource-limit" });

  let archives: RunPlan["archives"] = [];
  if (needs.runsSubmission) {
    const { tree } = subject;
    if (!tree) throw new Error("This criterion needs delivered repository changes.");
    const touched = protectedChanges(tree.changed, needs.protected);
    if (touched.length) return failed(`The delivery changes ${touched.length === 1 ? touched[0] : `${touched.length} protected files, including ${touched[0]}`}. The agreement does not allow changes there.`, { details: { protected: touched.slice(0, 20) } });
    if (tree.sizeBytes > CHECK_TREE_BYTES) return failed(`The repository with these changes is larger than the ${CHECK_TREE_BYTES / 1024 / 1024} MiB that can be checked.`, { cause: "resource-limit" });
    archives = [...needs.dependencies.map(name => {
      const archive = materials.dependencies.get(name);
      if (!archive) throw new Error(`The committed archive ${name} is missing from the evaluation.`);
      return { packed: true, open: async () => Readable.from(verifiedBytes(await archive.open(), archive.sha256)) };
    }), { refuses: tree.created, open: async () => Readable.from(verifiedTree(await tree.open(), tree.digest)) },
    ...(needs.tests.length ? [{ ...filesArchive(needs.tests.map(({ input: name, path }) => ({ path, content: input(name) }))), replaces: needs.tests.map(item => item.path) }] : [])];
  }
  const launch = async (environment: string, plan: Pick<RunPlan, "archives" | "steps" | "stopOnFailure">) => {
    const image = materials.images[environment];
    if (!image) return { kind: "infrastructure" as const, code: "sandbox-unavailable" as const, message: `The agreement has no image for the environment ${environment}.` };
    log(`sandbox: ${image}`);
    const report = await launcher({ image, timeoutMs: config.timeoutSeconds * 1000, ...plan });
    // Whatever comes with the packages is the sponsor's. A file added among them could replace or shadow what the checks rely on.
    if (report.kind === "refused") return { ...report, delivered: true as const };
    if (report.kind === "no-space") {
      // The agreement's own files fit together or do not whatever was delivered, so only a delivery that adds to them can be at fault.
      if (needs.runsSubmission && report.archive >= needs.dependencies.length && subject.tree && subject.tree.growth > 0) return { ...report, delivered: true as const };
      return { kind: "infrastructure" as const, code: "evaluator-material" as const, message: `The task's files do not fit in the ${CHECK_LIMITS.workMiB} MiB of a sandbox. The submission is not at fault.` };
    }
    if (report.kind === "ran") for (const [index, step] of [...report.steps, ...(report.cut ? [report.cut] : [])].entries()) {
      log(`$ ${readable(Buffer.from(plan.steps[index].command))}`);
      // A command that failed is explained by its output; one that succeeded needs little.
      for (const line of tail(step, step.exit === 0 ? 5 : 60)) log(line);
      log(step === report.cut ? `stopped at the ${report.ended === "time-limit" ? "time" : "memory"} limit` : `exit ${step.exit}`);
    }
    return report;
  };

  if ("commands" in config) {
    const report = await launch(config.environment, { archives, stopOnFailure: true, steps: config.commands.map(command => ({ command })) });
    if (report.kind !== "ran") return blocked(report);
    const passed = report.steps.filter(step => step.exit === 0).length;
    const extra = { metric: passed, details: { commands: report.steps.map((step, index) => ({ command: config.commands[index], exit: step.exit })), tests: config.commands.length, passed, failed: config.commands.length - passed } };
    const limit = exceeded(report, config.timeoutSeconds);
    if (limit) return failed(`"${config.commands[report.steps.length]}" ${limit}.`, { ...extra, cause: "resource-limit" });
    const last = report.steps.at(-1)!;
    if (last.exit !== 0) return failed(`"${config.commands[report.steps.length - 1]}" exited with ${last.exit}.`, extra);
    return { result: { status: "passed", summary: config.commands.length === 1 ? `"${config.commands[0]}" succeeded.` : `All ${config.commands.length} commands succeeded.`, ...extra } };
  }

  if ("cases" in config) {
    const build = config.build ? [{ command: config.build }] : [];
    const report = await launch(config.environment, { archives, stopOnFailure: false, steps: [...build, ...config.cases.map(item => ({ command: item.command, ...(item.stdin ? { stdin: input(item.stdin) } : {}) }))] });
    if (report.kind !== "ran") return blocked(report);
    const limit = exceeded(report, config.timeoutSeconds);
    const total = config.cases.length;
    if (build.length && report.steps[0]?.exit !== 0) {
      return failed(`The build ${limit ?? `exited with ${report.steps[0].exit}`}.`, { metric: 0, details: { tests: total, passed: 0, failed: total, ...(limit ? {} : { exit: report.steps[0].exit }) }, ...(limit ? { cause: "resource-limit" as const } : {}) });
    }
    const outputs = report.steps.slice(build.length);
    const cases = config.cases.map((item, index) => {
      const output = outputs[index];
      if (!output) return { case: index + 1, matched: false, reason: "not finished" };
      if (output.exit !== 0) return { case: index + 1, matched: false, exit: output.exit, reason: `exited with ${output.exit}` };
      if (output.truncated) return { case: index + 1, matched: false, reason: `printed more than ${OUTPUT_BYTES / 1024 / 1024} MiB` };
      const compared = runPureAdapter("output-match@1", config.format, output.stdout, caseMatch(config, item), new Map([[item.expected, input(item.expected).toString("utf8")]]));
      if (compared.status === "passed") return { case: index + 1, matched: true };
      const locations = compared.details?.locations as { path: string; reason: string }[] | undefined;
      return { case: index + 1, matched: false, reason: locations?.length ? locations.slice(0, 3).map(item => `${item.path}: ${item.reason}`).join("; ") : compared.summary.replace("The artifact", "The output").replace("The bytes do", "It does") };
    });
    const passed = cases.filter(item => item.matched).length;
    for (const item of cases) log(`case ${item.case}: ${item.matched ? "matches" : item.reason}`);
    const extra = { metric: passed, details: { cases, tests: total, passed, failed: total - passed } };
    if (limit) return failed(`The program ${limit}. ${passed} of ${total} cases matched before that.`, { ...extra, cause: "resource-limit" });
    return passed === total ? { result: { status: "passed", summary: `The output matched in ${total === 1 ? "the one case" : `all ${total} cases`}.`, ...extra } } : failed(`The output matched in ${passed} of ${total} cases.`, extra);
  }

  let output = subject.content;
  if (config.run) {
    const report = await launch(config.environment, { archives, stopOnFailure: true, steps: [{ command: config.run.command, ...(config.run.stdin ? { stdin: input(config.run.stdin) } : {}) }] });
    if (report.kind !== "ran") return blocked(report);
    const limit = exceeded(report, config.timeoutSeconds);
    if (limit) return failed(`The program ${limit}.`, { cause: "resource-limit" });
    const [step] = report.steps;
    if (step.exit !== 0) return failed(`The program exited with ${step.exit}, so there is nothing to score.`, { details: { exit: step.exit } });
    if (step.truncated) return failed(`The program printed more than ${OUTPUT_BYTES / 1024 / 1024} MiB, so its output cannot be scored.`, { cause: "resource-limit" });
    output = step.stdout;
  }
  if (!output) throw new Error("There is nothing to score.");
  const scorer = (content: Buffer) => launch(config.scorer.environment, { stopOnFailure: true, archives: [filesArchive([...config.scorer.files.map(name => ({ path: name, content: input(name) })), { path: "output", content }])], steps: [{ command: config.scorer.command }] });
  const read = (report: Extract<RunReport, { kind: "ran" }>): { value: number } | { rejected: string } | { broken: string } => {
    if (report.ended !== "completed") return { broken: exceeded(report, config.timeoutSeconds)! };
    const [step] = report.steps;
    const said = readable(step.stdout).trim().split("\n").at(-1)!.trim();
    if (step.exit === 1) return { rejected: said };
    if (step.exit !== 0) return { broken: `exited with ${step.exit}` };
    const value = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(said) ? Number(said) : NaN;
    return Number.isFinite(value) ? { value } : { broken: "did not print a number on its last line" };
  };
  const report = await scorer(output);
  if (report.kind !== "ran") return blocked(report);
  const scored = read(report);
  if ("rejected" in scored) return failed(`The scorer rejected the output${scored.rejected ? `: ${scored.rejected.slice(0, 200)}` : "."}`);
  if ("broken" in scored) {
    // Either the output broke the scorer, or the scorer is broken. The committed example tells which.
    log("The scorer runs again on the committed example.");
    const control = await scorer(input(config.scorer.example));
    if (control.kind === "infrastructure") return control;
    const example = control.kind === "ran" ? read(control) : { broken: "did not fit in the sandbox" };
    if ("value" in example) return failed(`The scorer ${scored.broken} on this output. It works on the task's example output.`, report.ended === "completed" ? {} : { cause: "resource-limit" });
    return { code: "evaluator-material", message: `The committed scorer ${scored.broken}, and it does not accept the task's own example output either. The submission is not at fault.` };
  }
  const { value } = scored;
  const extra = { metric: value, details: { score: value } };
  if (config.minimum !== undefined && value < config.minimum) return failed(`Scored ${value}. At least ${config.minimum} is needed.`, extra);
  if (config.maximum !== undefined && value > config.maximum) return failed(`Scored ${value}. At most ${config.maximum} is allowed.`, extra);
  return { result: { status: "passed", summary: `Scored ${value}.`, ...extra } };
}
