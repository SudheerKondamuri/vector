/**
 * What an agreement asks for, how each requirement is checked and what a check found, in words for people who never saw Vector. Everything
 * comes from the committed terms and the recorded results. What the server says about a result is used wherever nothing simpler is true.
 */
import type { ReviewStage } from "../competitive/lifecycle.ts";
import { checkSettings } from "../work/settings.ts";
import { PERSON } from "./course.ts";
import type { CandidateView, CriterionOutcomeStatus, CriterionOutcomeView, DiscoveryCriterion, DiscoveryTask, EvidenceReceipt, OriginalResult, ReviewView, SponsorRecord, SubmissionEvidenceView, VerificationCorrection, WorkRecord } from "./types";
import { count, list, lower, span } from "./words.ts";

type Result = EvidenceReceipt["results"][number];
interface Config {
  minWords?: number; maxWords?: number; requiredHeadings?: string[]; minimum?: number; maximum?: number; expected?: string; ignoreOrder?: boolean; absoluteTolerance?: number; format?: string; tests?: ({ path: string } | string)[];
  environment?: string; timeoutSeconds?: number; protected?: string[]; dependencies?: string[]; commands?: string[]; build?: string; cases?: { command: string }[]; run?: { command: string }; scorer?: { environment?: string; command: string };
}
const configOf = (item: DiscoveryCriterion) => (item.config && typeof item.config === "object" ? item.config : {}) as Config;
/** These start programs, in the sandbox and never in Vector itself. */
export const runs = (method: string) => ["repository-tests@1", "program-output@1", "score@1", "node-test@1"].includes(method);

/** How a requirement is checked, in one sentence. */
export function how(item: DiscoveryCriterion): string {
  const config = configOf(item);
  switch (item.method as string) {
    case PERSON: return "The sponsor decides and says why.";
    case "artifact-format@1": return "Vector checks that the file can be read.";
    case "json-array-length@1": return "Vector counts the entries.";
    case "json-schema@1": return "Vector compares the data with the agreed form.";
    case "csv-schema@1": return "Vector compares every row with the agreed form.";
    case "numeric-metric@1": return "Vector measures it.";
    case "document-structure@1": return !config.requiredHeadings?.length ? "Vector counts the words." : config.minWords === undefined && config.maxWords === undefined ? "Vector looks for the headings." : "Vector counts the words and looks for the headings.";
    case "output-match@1": return "Vector compares it with the expected answer.";
    case "patch-applies@1": return "Vector applies the patch to the original files.";
    case "node-test@1": return "Vector runs the tests in a sealed sandbox.";
    case "repository-tests@1": return `Vector runs ${config.commands && config.commands.length > 1 ? `${config.commands.length} commands` : "a command"} on the project in a sealed sandbox.`;
    case "program-output@1": return "Vector runs the program in a sealed sandbox and compares what it prints.";
    case "score@1": return config.run ? "Vector runs the program in a sealed sandbox and scores what it prints." : "Vector scores it with the sponsor’s scorer in a sealed sandbox.";
    default: return "Vector checks it automatically.";
  }
}

const within = (config: Config) => [config.minimum !== undefined ? `at least ${config.minimum}` : "", config.maximum !== undefined ? `at most ${config.maximum}` : ""].filter(Boolean).join(" and ");
export interface Exact { lines: string[]; commands: string[]; schema?: unknown }
/** The settings of a check in full, for whoever has to pass it. `format`: of the file that is checked. */
export function exactly(item: DiscoveryCriterion, format?: string, original?: OriginalResult): Exact {
  if (!runs(item.method) || item.method === "node-test@1") return { commands: [], ...checkSettings(item.method, item.config, format) };
  const config = configOf(item), commands = config.commands ?? (config.cases ? [...(config.build ? [config.build] : []), ...new Set(config.cases.map(each => each.command))] : config.run ? [config.run.command] : []), ends = within(config);
  const environment = config.run || !config.scorer ? config.environment : config.scorer.environment ?? config.environment, added = config.tests?.map(each => typeof each === "string" ? each : each.path) ?? [];
  return { commands, lines: [
    ...(environment ? [`It runs in the environment ${environment}, without a network, for at most ${span(config.timeoutSeconds ?? 300)}.`] : []),
    ...(config.cases ? [`${count(config.cases.length, "case is", "cases are")} compared with the expected output${config.format !== "text" && config.absoluteTolerance ? `, and numbers may differ by ${config.absoluteTolerance}` : ""}${config.ignoreOrder ? ", in any order" : ""}.`] : []),
    ...(config.scorer ? [`${config.run ? "What it prints is" : "Your file is"} scored by the sponsor’s scorer, which runs apart from it.${ends ? ` It must score ${ends}.` : ""}`] : []),
    ...(added.length ? [`These files are added before the commands run: ${added.join(", ")}.`] : []),
    ...(config.protected?.length ? [`Do not change ${list(config.protected)}. A delivery that does fails.`] : []),
    ...(original ? [original.score !== undefined ? `The original project scores ${original.score}${original.status === "passed" ? "." : ", which is not enough."}` : original.status === "passed" ? "The original project passes this. Keep it that way." : "The original project fails this."] : []),
    ...(config.dependencies?.length ? [`Unpacked into the project first: ${list(config.dependencies)}.`] : []),
  ] };
}

export interface Finding {
  text: string;
  /** A measured value and what is allowed. */
  range?: { value: number; min?: number; max?: number; unit: string };
  /** The places in the file that the check is about. */
  places: string[];
  /** Every single thing that is wrong, as far as it was recorded. */
  more: string[];
}
/** The name of a place in a text, as the page that shows the text writes it. */
export const placeName = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
/** The checks stop recording after so many, so the true number can be higher. */
const found = (value: number, most: number, one: string, more?: string) => value >= most ? `At least ${lower(count(most, one, more))}` : count(value, one, more);
const number = (value: number) => value.toLocaleString("en-GB", { maximumFractionDigits: 6 });

/** What a check found. `best`: which way a measured result counts in a competition. */
export function finding(item: DiscoveryCriterion, result: Result | undefined, status: CriterionOutcomeStatus | string, best?: "min" | "max"): Finding {
  const config = configOf(item), value = result?.metric, passed = status === "passed", failed = status === "failed", details = result?.details ?? {}, places = (config.requiredHeadings ?? []).map(placeName);
  const say = (text: string, rest: Partial<Finding> = {}): Finding => ({ text, places, more: [], ...rest });
  if (item.method === PERSON) return say(passed ? "Meets it." : failed ? "Does not meet it." : "Waits for a decision.");
  if (status === "re-executing") return say("It is being checked again.");
  if (status === "execution-error" || status === "unresolved") return say("A technical problem stopped the check. That does not count against the work.");
  if (!passed && !failed) return say(status === "inconclusive" ? "The check gave no clear result." : "Not checked yet.");
  const hidden = /hidden evaluation material/.test(result?.summary ?? ""), own = result?.summary && !hidden ? result.summary : "";
  switch (item.method as string) {
    case "artifact-format@1": return say(passed ? "The file can be read." : own || "The file cannot be read.");
    case "json-array-length@1": return say(value === undefined ? own : `${number(value)} ${value === 1 ? "entry" : "entries"}.`);
    case "json-schema@1": {
      const wrong = (Array.isArray(details.violations) ? details.violations : []) as { path?: string; message?: string }[];
      return say(passed ? "The data has the agreed form." : wrong.length ? `${found(wrong.length, 20, "place does", "places do")} not have the agreed form.` : own || "The data does not have the agreed form.", { more: wrong.map(each => `${!each.path || each.path === "$" ? "The whole file" : each.path.replace(/^\$?\./, "")}: ${each.message ?? "not as agreed"}`) });
    }
    case "csv-schema@1": {
      const wrong = (Array.isArray(details.violations) ? details.violations : []) as { row?: number; column?: string; message?: string }[];
      return say(passed ? value === undefined ? "Every row has the agreed form." : `${value === 1 ? "The one row has" : `All ${number(value)} rows have`} the agreed form.` : wrong.length ? `${found(wrong.length, 20, "place does", "places do")} not have the agreed form.` : own || "Not every row has the agreed form.",
        { more: wrong.map(each => `Row ${each.row ?? "?"}${each.column ? `, ${each.column}` : ""}: ${each.message ?? "not as agreed"}`) });
    }
    case "numeric-metric@1": return value === undefined ? say(own || (passed ? "It is in the agreed range." : "It is not in the agreed range.")) : config.minimum === undefined && config.maximum === undefined ? say(`${number(value)}.`) : say("", { range: { value, min: config.minimum, max: config.maximum, unit: "" } });
    case "document-structure@1": {
      const problems = Array.isArray(details.problems) ? details.problems.map(String) : [], missing = problems.map(each => /^Missing required heading\(s\): (.*)\.$/.exec(each)?.[1]).find(Boolean);
      const headings = !places.length ? "" : missing ? `Missing: ${missing}.` : failed && !problems.length && value === undefined ? own : places.length === 1 ? "The heading is there." : `All ${places.length} headings are there.`;
      if (value === undefined) return say(headings || own || (passed ? "The text has the agreed form." : "The text does not have the agreed form."));
      const range = config.minWords !== undefined || config.maxWords !== undefined ? { value, min: config.minWords, max: config.maxWords, unit: "words" } : undefined;
      return say(headings || (range ? "" : `${number(value)} words.`), range ? { range } : {});
    }
    case "output-match@1": {
      const answer = hidden ? "the hidden answer" : "the expected answer", wrong = (Array.isArray(details.locations) ? details.locations : []) as { path?: string; reason?: string }[];
      return say(passed ? `Equal to ${answer}.` : value !== undefined ? `${found(value, 10, "difference", "differences")} from ${answer}.` : own || `Different from ${answer}.`, { more: wrong.map(each => `${!each.path || each.path === "$" ? "The whole file" : each.path.replace(/^\./, "")}: ${each.reason}`) });
    }
    case "patch-applies@1": return say(passed ? `The patch applies${Array.isArray(details.files) ? ` to ${lower(count(details.files.length, "file"))}` : ""}.` : own || "The patch does not apply.");
    case "node-test@1": case "repository-tests@1": {
      if (hidden) return say(passed ? "It passes the hidden tests." : typeof details.failed === "number" ? `${count(details.failed, "hidden test fails", "hidden tests fail")}.` : "It fails the hidden tests.");
      return say(passed ? config.commands?.length === 1 ? `${config.commands[0]} succeeds.` : config.commands ? `All ${config.commands.length} commands succeed.` : value === undefined ? "Every test passes." : `${value === 1 ? "The one test passes" : `All ${number(value)} tests pass`}.` : own || "The tests fail.");
    }
    case "program-output@1": {
      const all = typeof details.tests === "number" ? details.tests : undefined, wrong = typeof details.failed === "number" ? details.failed : undefined, kind = hidden ? "hidden case" : "case";
      return say(passed ? all === 1 ? `The one ${kind} comes out right.` : `Every ${kind} comes out right.` : wrong !== undefined && all === 1 ? `The one ${kind} comes out wrong.` : wrong !== undefined && all ? `${number(wrong)} of ${number(all)} ${kind}${all === 1 ? "" : "s"} ${wrong === 1 ? "comes" : "come"} out wrong.` : own || "It does not print what was expected.");
    }
    case "score@1": {
      if (value === undefined) return say(own || (passed ? "The score is good enough." : "The score is not good enough."));
      const side = best ? ` ${best === "min" ? "Lower" : "Higher"} is better.` : "";
      return config.minimum === undefined && config.maximum === undefined ? say(`${number(value)}.${side}`) : say(side.trim(), { range: { value, min: config.minimum, max: config.maximum, unit: "" } });
    }
    default: return say(own || (passed ? "As agreed." : "Not as agreed."));
  }
}

/** The receipt whose results count now. The server lists the newest first. */
export const receiptOf = ({ receipts, verification }: Pick<SubmissionEvidenceView, "receipts" | "verification">) => receipts.find(item => item.evidenceHash === verification?.currentEvidence) ?? receipts[0];
/** What the commands of one check printed. The output of hidden checks reaches only the people who may see it. */
export function outputOf(criterion: string, submission: Pick<SubmissionEvidenceView, "receipts" | "verification" | "restricted">): { lines: string[]; hidden: boolean } {
  const receipt = receiptOf(submission), restricted = submission.restricted?.find(item => item.attempt === receipt?.attempt)?.logs ?? [], start = `${criterion}: `;
  const lines = [...restricted, ...(receipt?.logs ?? [])].filter(line => line.startsWith(start)).map(line => line.slice(start.length)).filter(line => !line.startsWith("sandbox: "));
  return { lines, hidden: restricted.some(line => line.startsWith(start)) };
}

export const oneAtATime = ({ policies }: Pick<DiscoveryTask, "policies">) => (policies?.participation.mode ?? "open") !== "open";
export function wins({ selection, policies }: Pick<DiscoveryTask, "selection" | "policies">): string {
  if (oneAtATime({ policies })) return "One person works on it at a time. The first delivery that meets every requirement gets the whole reward.";
  return selection.method === "first-valid" ? "The first delivery that meets every requirement wins." : selection.method === "best-measured" ? `Among the deliveries that meet every requirement, the ${selection.direction === "max" ? "highest" : "lowest"} measured result wins.` : "The sponsor chooses among the deliveries that meet every requirement.";
}

export const endOf = ({ schedule }: Pick<DiscoveryTask, "schedule">, stage: ReviewStage) => schedule.find(item => item.stage === stage)?.endsAt;
export interface Moment { label: string; at: string | null; more?: string }
const HOUR = 3_600_000;
/** The dates of an agreement in their order, and what happens at each. Older agreements always wait for a reviewer, newer ones end by themselves. */
export function moments(task: Pick<DiscoveryTask, "policies" | "schedule" | "selection" | "mode">): Moment[] {
  const { policies, selection, mode } = task, end = (stage: ReviewStage) => endOf(task, stage) ?? null, settlement = policies?.settlement, out: Moment[] = [{ label: "Deliver by", at: end("submission") }];
  if (settlement?.id !== "standing-outcome@1") {
    if (mode !== "automatic" || selection.method === "sponsor-choice") out.push({ label: "The sponsor decides by", at: end("sponsor-review") });
    out.push({ label: "Object by", at: end("challenge") }, { label: "The first reviewer acts by", at: end("primary") }, { label: "The second reviewer acts by", at: end("backup"), more: "Only if the first one did not." });
    if (end("recovery-backup")) out.push({ label: "Extra time until", at: end("recovery-backup"), more: "Either reviewer can still sign the outcome." });
    return [...out, ...(policies ? [{ label: "Nobody settled it", at: policies.fallback.availableAt, more: "From then on the reward can go back to the sponsor." }] : [])].filter(item => item.at);
  }
  const { attestor, reviewed, silenceAccepts, release, proposalHours = 48 } = settlement;
  if (selection.method === "sponsor-choice") out.push({ label: "The sponsor chooses by", at: end("sponsor-review"), more: "If they do not, a reviewer chooses." });
  else if (mode !== "automatic") out.push({ label: "The sponsor decides by", at: end("sponsor-review"), more: silenceAccepts ? `What they leave open counts as met${mode === "hybrid" ? ", if every automatic check passed" : ""}.` : "What they leave open goes to a reviewer." });
  const closed = end("challenge");
  out.push({ label: "Object by", at: closed, more: reviewed ? "A reviewer rules on it." : "The check then runs once more, and that result stands." });
  out.push(attestor && closed ? { label: "The winner is paid", at: new Date(Date.parse(closed) + proposalHours * HOUR).toISOString(), more: `The outcome is announced on the chain first and waits there for ${proposalHours} hours.${reviewed ? " A reviewer can settle it sooner." : ""}${release ? " The sponsor can pay accepted work earlier." : ""}` }
    : { label: "The winner is paid", at: null, more: "As soon as a reviewer signs the outcome." });
  return [...out, { label: "Nobody settled it", at: policies!.fallback.availableAt, more: "From then on the reward can go back to the sponsor." }];
}

/** The periods in which a reviewer decides alone. */
export function turnsOf(task: Pick<DiscoveryTask, "schedule">, role: "primary" | "backup") {
  const own: [ReviewStage, ReviewStage][] = role === "primary" ? [["challenge", "primary"], ["backup", "recovery-primary"]] : [["primary", "backup"], ["recovery-primary", "recovery-backup"]];
  return own.flatMap(([from, to]) => { const start = endOf(task, from), end = endOf(task, to); return start && end ? [{ from: start, to: end }] : []; });
}
/** What a reviewer may have to do, by the terms of this agreement. */
export function dutiesOf({ criteria, selection, policies }: Pick<DiscoveryTask, "criteria" | "selection" | "policies">): string[] {
  const settlement = policies?.settlement, judged = criteria.some(item => item.method === PERSON), automatic = criteria.some(item => item.method !== PERSON);
  return [
    "Somebody objects to a result: you decide who is right.",
    ...(automatic ? ["An automatic check is demonstrably wrong: you have it run again. You cannot set its result yourself."] : []),
    ...(selection.method === "sponsor-choice" ? ["The sponsor does not choose a winner: you choose."] : judged && !settlement?.silenceAccepts ? ["The sponsor does not judge in time: you judge."] : []),
    `The outcome is final: you can sign it, and the reward moves at once. ${settlement?.attestor ? `If no reviewer signs, it is paid ${settlement.proposalHours ?? 48} hours later without you.` : "If no reviewer signs, a winner can go unpaid."}`,
  ];
}

/** What is recorded about the sponsor here. It is not a rating. */
/** `what`: what is counted, which is every agreement but the one that somebody reads. */
export function sponsorText({ funded, paid, returned, unsettled }: SponsorRecord, what = "other agreement"): string {
  if (!funded) return "This is the first agreement that this sponsor has paid in here.";
  const open = funded - paid - returned - unsettled, some = (value: number, what: string, one = what) => value ? [lower(count(value, one, what))] : [];
  const parts = [...some(paid, "paid a winner"), ...some(returned, "returned the reward because nothing met the requirements"), ...some(unsettled, "returned it because nobody settled in time"), ...some(open, "are still open", "is still open")];
  return `${count(funded, what)} with a reward in escrow: ${list(parts)}.`;
}
/** What is recorded about the work of an account here. */
export function recordText({ submitted, won, lapsed }: WorkRecord): string {
  if (!submitted && !lapsed) return "New here. This would be their first agreement.";
  return `${submitted ? won ? `Won ${won} of ${submitted} ${submitted === 1 ? "agreement" : "agreements"} here` : `Delivered ${submitted === 1 ? "once" : `${submitted} times`} here and won none yet` : "Never delivered here yet"}. ${lapsed ? `Let ${lower(count(lapsed, "place", "places"))} go unused` : "Never let a place go unused"}.`;
}

export const state = (candidate: Pick<CandidateView, "outcomes">, id: string): CriterionOutcomeStatus => candidate.outcomes.find(item => item.criterion === id)?.status ?? "not-evaluated";
/** The same results in the signs that stand on the cords. */
export const signOf = (status: CriterionOutcomeStatus | string) => status === "passed" || status === "failed" || status === "contested" ? status : "waiting";
export const verdict = (status: string) => status === "passed" ? "Meets it" : status === "failed" ? "Does not meet it" : "Open";
/** Numbers that somebody names in a statement. */
export const numbers = (text: string) => new Set([...text.matchAll(/\d+(?:[.,]\d+)?/g)].map(match => match[0]));

const FORMATS: Record<string, string> = { "change-set": "in the attached project", file: "one file of any type", json: "JSON", csv: "a CSV table", markdown: "a text, in Markdown", text: "a plain text", "unified-diff": "a patch" };
export const formatText = (format: string) => FORMATS[format] ?? format;
export const fileTitle = ({ name, format }: { name: string; format: string }) => format === "change-set" ? "Changed files" : name;

export interface Said { by: "sponsor" | "reviewer" | "silence"; outcome: string; text: string }
export interface Judged { criterion: DiscoveryCriterion; /** As recorded, or "contested" while somebody objects to it. */ status: CriterionOutcomeStatus | "contested"; outcome?: CriterionOutcomeView; said: Said[] }
/** Every requirement with what counts for one delivery. The review knows it for the latest version, an earlier one shows what was recorded for it. */
export function judgedOf({ criteria, disputes }: Pick<ReviewView, "criteria" | "disputes">, candidate: Pick<CandidateView, "id" | "outcomes">, submission: SubmissionEvidenceView | null, latest = true): Judged[] {
  return criteria.map(criterion => {
    const { id } = criterion, by = (list: SubmissionEvidenceView["assessments"] | undefined) => list?.find(item => item.criterion === id), sponsor = by(submission?.assessments), reviewer = by(submission?.reviewerAssessments);
    const recorded = submission && receiptOf(submission)?.results.find(item => item.criterion === id), outcome: CriterionOutcomeView | undefined = latest ? candidate.outcomes.find(item => item.criterion === id) : recorded ? { criterion: id, status: reviewer?.outcome ?? sponsor?.outcome ?? recorded.status, metric: recorded.metric } : undefined;
    const contested = latest && disputes.some(item => !item.outcome && !item.lapsed && (item.kind === "eligibility" ? item.targetSubmissionId === candidate.id && item.targetCriterion === id : item.kind === "rejection" && item.submissionId === candidate.id && item.criterion === id));
    return { criterion, outcome, status: contested ? "contested" : outcome?.status ?? "not-evaluated", said: [
      ...(sponsor ? [{ by: "sponsor" as const, outcome: sponsor.outcome, text: sponsor.reason }] : []), ...(reviewer ? [{ by: "reviewer" as const, outcome: reviewer.outcome, text: reviewer.reason }] : []),
      ...(!sponsor && !reviewer && outcome?.source === "silence" ? [{ by: "silence" as const, outcome: outcome.status, text: "The sponsor did not decide in time. By the agreement that counts as met." }] : []),
    ] };
  });
}

export interface Standing { kind: "stopped" | "running" | "failed" | "refused" | "waiting" | "met"; title: string; text: string }
/** The checks run once more, for whatever reason. */
export const standingAgain = (subject: string): Standing => ({ kind: "running", title: `${subject} is being checked again`, text: "The new result counts. It comes within minutes, by the same rules for everybody." });
/** How one delivery stands, for whoever looks at it. `subject`: "Your page", or "The page of Participant 1". */
export function standingOf(judged: Judged[], subject: string, viewer: "sponsor" | "reviewer" | "participant"): Standing {
  const real = judged.map(item => ({ ...item, now: item.outcome?.status ?? "not-evaluated" })), of = (...status: string[]) => real.filter(item => status.includes(item.now)), broken = of("failed"), open = of("pending-human-review", "inconclusive"), objections = judged.filter(item => item.status === "contested").length;
  const more = objections ? ` There is an objection to ${objections === 1 ? "one result" : `${lower(count(objections, "result"))}`}.` : "";
  if (of("execution-error", "unresolved").length) return { kind: "stopped", title: `${subject} has no result yet`, text: "A technical problem on this server stopped the checks. That is not a fault of the work, and it does not count against it." };
  if (of("re-executing").length) return standingAgain(subject);
  if (of("not-evaluated").length) return { kind: "running", title: `${subject} is being checked`, text: "The result comes within minutes, by the same rules for everybody." };
  if (broken.length && broken.every(item => item.criterion.method === PERSON)) {
    const who = broken.some(item => item.said.some(each => each.by === "reviewer" && each.outcome === "failed")) ? "A reviewer rejects" : viewer === "sponsor" ? "You reject" : "The sponsor rejects";
    return { kind: "refused", title: `${who} ${lower(subject)}`, text: `${real.length > broken.length ? "It passes everything else. " : ""}${count(broken.length, "requirement is", "requirements are")} not met, and the reason stands next to ${broken.length === 1 ? "it" : "each"}.${more}` };
  }
  if (broken.length) return { kind: "failed", title: `${subject} fails ${lower(count(broken.length, "requirement"))}`, text: `${open.length ? `${count(open.length, "other requirement needs", "other requirements need")} a person.` : `What is wrong stands next to ${broken.length === 1 ? "it" : "each"}.`}${more}` };
  if (open.length) return { kind: "waiting", title: real.length > open.length ? `${subject} passes the automatic checks` : `${subject} waits for a decision`, text: `${count(open.length, "requirement needs", "requirements need")} a person.${more}` };
  return { kind: "met", title: `${subject} meets every requirement`, text: more.trim() };
}

/** Whether the viewer decides this requirement for this delivery now. What counts because the sponsor said nothing, a reviewer can still decide. */
export const mayJudge = ({ actions }: Pick<ReviewView, "actions">, outcome: CriterionOutcomeView | undefined) => outcome?.status === "pending-human-review" ? actions.assessIndependently || (actions.assess && !outcome.escalated) : outcome?.source === "silence" && actions.assessIndependently;
/** Whether the sponsor can ask for a better version: once for each version, and not for work that has won already by coming first. */
export function mayAskAgain({ actions, selection, revisions, maxRevisions }: Pick<ReviewView, "actions" | "selection" | "revisions" | "maxRevisions">, candidate: Pick<CandidateView, "id" | "eligibility">) {
  const last = revisions[candidate.id]?.at(-1);
  return actions.requestChanges && Boolean(last) && last!.revision < maxRevisions && !last!.changeRequest && !(selection.method === "first-valid" && candidate.eligibility === "eligible");
}

/** What follows when the checks could not finish, and whether somebody can start them again here. */
export function unfinished({ status, unrecoverable, retriesRemaining }: NonNullable<SubmissionEvidenceView["verification"]>, { replaced, reviewed }: { replaced: boolean; reviewed: boolean }): { text: string; again: boolean } {
  if (unrecoverable) return { again: false, text: "A reviewer decided that no correct result can be made, so this delivery stays without one." };
  if (replaced) return { again: false, text: "A newer version replaced this one, so it does not need a result." };
  if (status !== "unresolved") return { again: false, text: "The checks start again by themselves." };
  if (retriesRemaining) return { again: true, text: `The checks can run again on the same files, ${retriesRemaining === 1 ? "one more time" : `${retriesRemaining} more times`}.` };
  return { again: false, text: `The checks were repeated as often as this server allows${reviewed ? ". A reviewer can have them run once more, or leave this delivery without a result." : ", so this delivery stays without a result."}` };
}

export const BASES: Record<Exclude<VerificationCorrection["basis"], "contested-result">, string> = {
  "replay-mismatch": "Repeating the check gives another result", "environment-defect": "The check ran in a wrong or incomplete environment", "adapter-defect": "The check itself works wrongly", "infrastructure-defect": "The server failed while the check ran",
};
/** Why recorded results were set aside. */
export const correctionText = ({ disposition, basis }: Pick<VerificationCorrection, "disposition" | "basis">) => `${disposition === "re-execute" ? "Checked again" : "Left without a result"}: ${basis === "contested-result" ? "somebody objected to the result" : BASES[basis].replace(/^./, first => first.toLowerCase())}.`;

export interface Step { title: string; text: string; print?: string }
/** Where a result comes from, step by step, with the fingerprints that prove it. */
export function proofOf({ bundleHash, evaluator, environment, hiddenMaterials, evidenceHash }: EvidenceReceipt): Step[] {
  const runtime = environment?.runtime ? `Node.js ${environment.runtime.replace(/^v/, "")}` : "", hidden = hiddenMaterials?.map(item => item.name) ?? [];
  return [
    { title: "The delivered files", text: "exactly as they came in", print: bundleHash },
    evaluator ? { title: `Vector’s evaluator ${evaluator.version}`, text: "the version that the terms name", print: evaluator.digest } : { title: "Vector’s evaluator", text: "recorded before its version was named" },
    environment?.isolation ? { title: environment.isolation === "microvm" ? "A virtual machine of its own" : "A sealed sandbox", text: `without a network${runtime && `, started from ${runtime}`}` } : { title: "A separate process", text: runtime || "apart from the website" },
    { title: "This result", text: hidden.length ? `${list(hidden)} ${hidden.length === 1 ? "stays" : "stay"} hidden from participants` : "nothing in it was hidden", print: evidenceHash },
  ];
}
