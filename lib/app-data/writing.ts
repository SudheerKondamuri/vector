/**
 * An agreement while its sponsor writes it: the words for every choice, where to begin, and what is still missing. The page shows all of it as
 * the text that everybody signs up to later. The server decides what can become an agreement, and this says the same while there is time.
 */
import { formatAmount, parseAmount } from "../competitive/lifecycle.ts";
import { settlementLane, TERM_LIMITS } from "../competitive/policies.ts";
import { isLarge } from "../work/formats.ts";
import { PERSON } from "./course.ts";
import type { AgreementDraft, DeliverableFormat, SetupCheck, SponsoredTaskDetail } from "./types";
import { count, lower } from "./words.ts";

export type Need = NonNullable<AgreementDraft["criteria"]>[number];
export type Settings = Record<string, unknown>;
type Mode = NonNullable<NonNullable<AgreementDraft["participation"]>["mode"]>;

/** Nothing is chosen for the sponsor that others would hold against them. These are only the usual lengths, and every one can be changed. */
export const BLANK: AgreementDraft = {
  deliverables: [], criteria: [], selection: { method: "sponsor-choice" }, capacity: 3, reviewHours: 168, challengeHours: 72,
  participation: { mode: "open", reservationMinutes: 1440, maxRevisions: 2 }, work: { access: "open" },
};

/* The words of the choices. */

/** A length of time in the largest unit that is exact: "90 minutes", "1 day". */
export function lasting(minutes: number): string {
  const [value, unit] = minutes % 1440 === 0 ? [minutes / 1440, "day"] : minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${value.toLocaleString("en-GB")} ${unit}${value === 1 ? "" : "s"}`;
}
/** The usual lengths to choose from, together with the one that was chosen somewhere else. */
export const lengths = (usual: readonly number[], now?: number): Record<number, string> => Object.fromEntries([...new Set([...usual, ...(now ? [now] : [])])].map(each => [each, lasting(each)]));
const HOUR = 60, DAY = 1440;
export const HOLDS = [30, 45, HOUR, 90, 2 * HOUR, 4 * HOUR, 8 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, 5 * DAY, 7 * DAY];
export const MORE_TIME = [DAY, 2 * DAY, 3 * DAY, 5 * DAY, 7 * DAY, 10 * DAY, 14 * DAY, 21 * DAY, 30 * DAY];
export const WINDOWS = [HOUR, 2 * HOUR, 4 * HOUR, 8 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, 5 * DAY, 7 * DAY, 10 * DAY, 14 * DAY, 21 * DAY, 30 * DAY];
export const PAUSES = [10, 15, HOUR, 6 * HOUR, 12 * HOUR, DAY];

export const WAYS: Record<Mode, string> = { open: "Everybody can take a place", claim: "One person or agent takes it", assigned: "I choose from offers" };
export const WINS = { "sponsor-choice": "the one that I like best", "first-valid": "the first one", "best-measured": "the one with the best result" } as const;
/** How often a delivery can be replaced, by how many times somebody may deliver. */
export const AGAIN: Record<number, string> = Object.fromEntries(Array.from({ length: TERM_LIMITS.maxRevisions[1] }, (_, index) => [index + 1, index === 0 ? "cannot replace their delivery" : `can replace it ${index === 1 ? "once" : index === 2 ? "twice" : `${index} times`}`]));
export const TRIES: Record<number, string> = { 0: "as often as it likes", 1: "once", 2: "twice", 3: "3 times", 5: "5 times", 10: "10 times" };

export const KINDS: Record<DeliverableFormat, string> = {
  markdown: "a text, in Markdown", text: "a plain text", json: "data, in JSON", csv: "a table, in CSV", "change-set": "the changed files of the project", "unified-diff": "a patch", file: "one file of any type",
};
const ENDINGS: Record<string, DeliverableFormat> = { md: "markdown", markdown: "markdown", json: "json", csv: "csv", txt: "text", diff: "unified-diff", patch: "unified-diff" };
export const kindOf = (name: string): DeliverableFormat => ENDINGS[/\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? ""] ?? "file";
/** What a file may be called. A space becomes a line, and what no system likes is left out. */
export const nameOf = (text: string) => text.replace(/\s+/g, "-").replace(/[^A-Za-z0-9._-]/g, "").replace(/^[^A-Za-z0-9]+/, "").slice(0, 100);
/** A name that none of the others has. */
export const free = (name: (number: number) => string, taken: string[], number = 1): string => taken.includes(name(number)) ? free(name, taken, number + 1) : name(number);

/** How a requirement is checked, as its sponsor says it. */
export const CHECKS: Record<string, string> = {
  [PERSON]: "I judge it", "document-structure@1": "Vector checks how it is built", "json-schema@1": "Vector checks the form of the data", "csv-schema@1": "Vector checks the form of the table",
  "output-match@1": "Vector compares it with the right answer", "numeric-metric@1": "Vector measures a number in it", "json-array-length@1": "Vector counts its entries",
  "repository-tests@1": "Vector runs my tests", "program-output@1": "Vector runs it and compares what it prints", "score@1": "Vector measures it with my program",
  "node-test@1": "Vector applies it and runs my test files", "patch-applies@1": "Vector applies the patch", "artifact-format@1": "Vector checks that it can be read",
};
/** What is known about a check: which files it can read, what it measures, and whether this Vector can do it. */
export interface Able { id: string; available: boolean; capabilities: { formats: readonly string[]; metric: string | null } }
const able = (checks: Able[], method: string) => checks.find(item => item.id === method);
/** Whether a check can read this kind of file. People can judge every kind. */
export const fits = (checks: Able[], method: string, format: string | undefined) => method === PERSON || !format || (able(checks, method)?.capabilities.formats.includes(format) ?? !checks.length);
/**
 * The checks for one kind of file that this Vector can do. One that was chosen before stays in the list, so that nobody wonders where it went.
 * As long as nobody knows what this Vector can do, nothing is called impossible.
 */
export const checksFor = (format: string | undefined, checks: Able[], now?: string): Record<string, string> => Object.fromEntries(Object.entries(CHECKS)
  .filter(([method]) => method === now || method === PERSON || (able(checks, method)?.available && fits(checks, method, format)))
  .map(([method, text]) => [method, method === PERSON || !checks.length || (able(checks, method)?.available && fits(checks, method, format)) ? text : `${text} (not possible ${able(checks, method)?.available ? "for this file" : "here"})`]));
/** These run commands of the agreement, so they are tried on the project before anybody relies on them. */
export const COMMANDS = ["repository-tests@1", "program-output@1", "score@1"];
export const runsCommands = (method: string) => COMMANDS.includes(method);

/** What a check measures, by the name that the server gives it. A measured requirement can decide who wins. */
const MEASURED: Record<string, string> = {
  elements: "the number of entries", rows: "the number of rows", value: "the measured number", words: "the number of words", "changed-lines": "the number of changed lines", "passed-tests": "the number of tests that pass",
  mismatches: "the number of differences", "passed-commands": "the number of commands that succeed", "passed-cases": "the number of cases that come out right", score: "the score",
};
export const measures = (checks: Able[], method: string) => { const metric = able(checks, method)?.capabilities.metric; return metric ? MEASURED[metric] ?? "its result" : null; };

/* The settings of the checks. */

export const recordOf = (value: unknown): Settings => value && typeof value === "object" && !Array.isArray(value) ? value as Settings : {};
export const textsOf = (value: unknown): string[] => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
export const recordsOf = (value: unknown): Settings[] => Array.isArray(value) ? value.map(recordOf) : [];

/** Where the settings of a check begin. `changes`: it is about the changed files of a project. */
export function settingsFor(method: string, environments: string[], changes: boolean): Settings | undefined {
  const environment = environments[0] ?? "node";
  return ({
    "repository-tests@1": { environment, commands: ["npm test"], timeoutSeconds: 300, protected: ["test", "package.json"] },
    "program-output@1": { environment, cases: [{ command: "", expected: "" }], format: "json", timeoutSeconds: 300 },
    "score@1": { environment, ...(changes ? { run: { command: "" } } : {}), scorer: { command: "", files: [], example: "" }, timeoutSeconds: 300 },
    "json-schema@1": { schema: schemaOf({ many: false, names: [] }) }, "csv-schema@1": { columns: [] }, "numeric-metric@1": { aggregate: "count" }, "document-structure@1": {}, "output-match@1": {}, "patch-applies@1": {}, "node-test@1": { timeoutSeconds: 30 },
  } as Record<string, Settings>)[method];
}
/** Changes some settings. Absent and empty mean the same, and an agreement should not carry empty settings. */
export function changed(settings: Settings, part: Settings): Settings {
  const next = { ...settings, ...part };
  for (const [key, value] of Object.entries(next)) if (value === undefined || value === "" || (Array.isArray(value) && !value.length && !["commands", "cases", "columns"].includes(key))) delete next[key];
  return next;
}

/** A form of data that fits into one sentence: one record or a list of them, and the fields that each one needs. */
export interface Fields { many: boolean; names: string[] }
export const schemaOf = ({ many, names }: Fields): Settings => { const one = { type: "object", required: names, properties: {} }; return many ? { type: "array", minItems: 1, items: one } : one; };
/** The sentence for a schema. Null when it says more than one sentence can. */
export function fieldsOf(schema: unknown): Fields | null {
  const one = (value: unknown) => { const { type, required, properties, ...rest } = recordOf(value); return type === "object" && Array.isArray(required) && !Object.keys(recordOf(properties)).length && !Object.keys(rest).length ? textsOf(required) : null; };
  const { type, items, minItems, ...rest } = recordOf(schema), single = one(schema), each = type === "array" && minItems === 1 && !Object.keys(rest).length ? one(items) : null;
  return single ? { many: false, names: single } : each ? { many: true, names: each } : null;
}

/** The files of the sponsor that a check reads, by the settings as they are now. */
export function filesOf({ method, config }: Pick<Need, "method" | "config">): string[] {
  const settings = recordOf(config), scorer = recordOf(settings.scorer), names = [settings.expected, ...textsOf(settings.files), ...recordsOf(settings.tests).map(item => item.input), ...recordsOf(settings.cases).flatMap(item => [item.stdin, item.expected]),
    recordOf(settings.run).stdin, ...textsOf(scorer.files), scorer.example];
  return method === PERSON ? [] : [...new Set(names.filter((name): name is string => typeof name === "string" && Boolean(name)))];
}

/** What a check still needs to know, in one line. Null when only the server can tell. */
function lacks({ method, config }: Need): string | null {
  const settings = recordOf(config), no = (value: unknown) => typeof value !== "string" || !value.trim(), scorer = recordOf(settings.scorer), cases = recordsOf(settings.cases);
  if (typeof config === "string") return "Its settings are not valid JSON yet";
  switch (method as string) {
    case "document-structure@1": return settings.minWords === undefined && settings.maxWords === undefined && !textsOf(settings.requiredHeadings).length ? "How many words, or which headings" : null;
    case "json-schema@1": { const fields = fieldsOf(settings.schema); return fields && !fields.names.length ? "The fields of the data" : null; }
    case "csv-schema@1": return !recordsOf(settings.columns).some(item => !no(item.name)) ? "The columns of the table" : recordsOf(settings.columns).some(item => no(item.name)) ? "The name of a column" : null;
    case "output-match@1": return no(settings.expected) ? "The right answer" : null;
    case "patch-applies@1": return !textsOf(settings.files).length ? "The files that the patch changes" : null;
    case "node-test@1": return !textsOf(settings.files).length ? "The files that the patch changes, and the tests" : !textsOf(settings.tests).length ? "The tests that have to pass" : null;
    case "repository-tests@1": return !textsOf(settings.commands).length ? "The command for your tests" : recordsOf(settings.tests).some(item => no(item.input) || no(item.path)) ? "Where the added test file belongs" : null;
    case "program-output@1": return !cases.length || cases.some(item => no(item.command)) ? "The command that runs the program" : cases.some(item => no(item.expected)) ? "What the program should print" : null;
    case "score@1": return settings.run !== undefined && no(recordOf(settings.run).command) ? "The command that runs the program" : no(scorer.command) ? "The command that measures" : !textsOf(scorer.files).length ? "The program that measures" : no(scorer.example) ? "An example that your program accepts" : null;
    default: return null;
  }
}

/* Changing the text. */

/** The other choices that follow from who does the work: with one at a time there is one place, and nothing to compare. */
export function withMode(draft: AgreementDraft, mode: Mode): AgreementDraft {
  const { maxReservationsPerAccount, cooldownMinutes, reservationMinutes, ...rest } = draft.participation ?? {};
  if (mode === "open") return { ...draft, capacity: draft.capacity === 1 || !draft.capacity ? 3 : draft.capacity, participation: trimmed({ ...rest, reservationMinutes, maxReservationsPerAccount: draft.participation?.mode === "claim" ? undefined : maxReservationsPerAccount, cooldownMinutes, mode }) };
  return { ...draft, capacity: 1, selection: { method: "first-valid" },
    participation: trimmed({ ...rest, mode, reservationMinutes: Math.max(reservationMinutes ?? 0, 3 * DAY), ...(mode === "claim" ? { maxReservationsPerAccount: maxReservationsPerAccount ?? 1, cooldownMinutes } : {}) }) };
}
export const trimmed = <Part extends object>(part: Part): Part => Object.fromEntries(Object.entries(part).filter(([, value]) => value !== undefined)) as Part;

/** Every requirement is about a file. What is about none, or about one that is gone, is about the first one. */
export function linked(draft: AgreementDraft): AgreementDraft {
  const names = (draft.deliverables ?? []).map(item => item.name), { criteria } = draft;
  return !names.length || !criteria?.some(item => !names.includes(item.deliverable)) ? draft : { ...draft, criteria: criteria.map(item => names.includes(item.deliverable) ? item : { ...item, deliverable: names[0] }) };
}
/** Another name for a file, also in the requirements that are about it. Its kind follows the ending until somebody chose another kind. */
export function renamed(draft: AgreementDraft, at: number, name: string): AgreementDraft {
  const { deliverables = [], criteria } = draft, { name: before, format } = deliverables[at];
  return { ...draft, deliverables: deliverables.map((item, index) => index === at ? { name, format: format === kindOf(before) ? kindOf(name) : format } : item), criteria: criteria?.map(item => item.deliverable === before ? { ...item, deliverable: name } : item) };
}
/** A number as people type it: 1,000 is a thousand, 2,5 is two and a half. Null for anything else. */
export function plainNumber(text: string): string | null {
  const typed = text.replace(/[\s_]/g, ""), plain = (/^-?[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(typed) ? typed.replaceAll(",", "") : typed.replace(",", ".")).replace(/\.$/, "").replace(/^(-?)\./, "$10.");
  return /^-?\d+(\.\d+)?$/.test(plain) ? plain : null;
}
/** The amount of a reward as it stands in its field, and back. */
export const amountText = (atomic: string | undefined, decimals: number) => atomic ? formatAmount(atomic, decimals, "").trim().replaceAll(",", "").replace(/\.00$/, "") : "";
export const amountOf = (text: string, decimals: number) => parseAmount(plainNumber(text) ?? "", decimals);

/** The name of a requirement for as long as its text can still become anything. */
const UNNAMED = /^requirement-\d+$/;
export const newNeed = (draft: AgreementDraft, description = "", method: string = PERSON): Need => ({ id: free(number => `requirement-${number}`, (draft.criteria ?? []).map(item => item.id)), description, deliverable: draft.deliverables?.[0]?.name ?? "result", method: method as Need["method"] });
/**
 * Programs name a requirement in their results, so before others see the text every one gets a name from its first words: "Every number is
 * right." is `every-number-is-right`. A name that somebody gave stays, and so does one in `keep`, because a result has it already.
 */
export function named(draft: AgreementDraft, keep: string[] = []): AgreementDraft {
  const { criteria = [], selection } = draft, taken = new Set<string>(), names = new Map<string, string>(), stays = (id: string) => !UNNAMED.test(id) || keep.includes(id);
  for (const { id } of criteria) if (stays(id)) taken.add(id);
  const seen = new Set<string>(), next = criteria.map(item => {
    if (stays(item.id) && !seen.has(item.id)) { seen.add(item.id); return item; }
    const words = item.description.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s-]/g, "").split(/[\s-]+/).filter(Boolean).slice(0, 5).join("-").slice(0, 40).replace(/-$/, "");
    const id = words ? free(number => number === 1 ? words : `${words}-${number}`, [...taken]) : free(number => `requirement-${number}`, [...taken]);
    taken.add(id); seen.add(id); if (!names.has(item.id)) names.set(item.id, id);
    return { ...item, id };
  });
  return next.every((item, at) => item.id === criteria[at].id) ? draft : { ...draft, criteria: next, selection: selection?.metric && names.has(selection.metric) ? { ...selection, metric: names.get(selection.metric) } : selection };
}

/** What is sent to be kept. A check whose settings are not ready is marked, so that the server keeps it as it is. */
export function toKeep(draft: AgreementDraft): AgreementDraft {
  const { selection, criteria, submissionDeadline, ...rest } = draft, saved: AgreementDraft = { ...rest, ...(submissionDeadline ? { submissionDeadline } : {}) };
  for (const key of ["primaryReviewerId", "backupReviewerId", "rewardAtomic"] as const) if (!saved[key]) delete saved[key];
  if (criteria) saved.criteria = criteria.map(({ id, description, deliverable, method, config }) => ({ id, description, deliverable, method, ...(config === undefined ? {} : { config }), ...(method === PERSON ? {} : { unfinished: "being written" }) }));
  if (selection?.method === "sponsor-choice") saved.selection = { method: selection.method, rules: selection.rules };
  else if (selection?.method === "best-measured") saved.selection = { method: selection.method, metric: selection.metric, direction: selection.direction ?? "min" };
  else if (selection) saved.selection = { method: selection.method };
  return saved;
}

/* What is missing. */

/** `id`: the field that it is about. */
export interface Gap { id: string; text: string }
export interface Around {
  task: Pick<SponsoredTaskDetail, "inputs" | "materials" | "draft"> | null; checks: Able[];
  /** Outcomes can be signed without reviewers here, where only automatic checks decide. */ attested: boolean;
  /** How the checks did on the project as it is now. Null when nothing was asked yet. */ trial: Pick<SetupCheck, "state" | "problems"> | null; now?: number;
}
/** The database returns the settings in another order. */
const ordered = (_: string, value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value;
/** A draft as one string that is the same for the same text, wherever it comes from. */
export const asText = (draft: unknown) => JSON.stringify(draft, ordered);
const same = (one: unknown, other: unknown) => asText(one) === asText(other);
/** Reviewers are optional where the checks decide everything and something else than a person can sign the outcome. */
export const canGoWithout = (draft: AgreementDraft, attested: boolean) => attested && settlementLane(draft as Parameters<typeof settlementLane>[0]) === "objective";

/** What a stranger could not know yet, in the order of the page. Empty when the text can be fixed. */
export function gapsOf(draft: AgreementDraft, { task, checks, attested, trial, now = Date.now() }: Around): Gap[] {
  const { deliverables = [], criteria = [], selection, participation = {}, work } = draft, { mode = "open", reservationMinutes, maxHoldMinutes, maxReservationsPerAccount, cooldownMinutes, maxRevisions } = participation, out: Gap[] = [];
  const gap = (when: unknown, id: string, text: string) => { if (when) out.push({ id, text }); }, blank = (text?: string) => !text?.trim();
  const outside = (key: keyof typeof TERM_LIMITS, value: number | undefined) => value !== undefined && !(Number.isInteger(value) && value >= TERM_LIMITS[key][0] && value <= TERM_LIMITS[key][1]);
  gap(blank(draft.title), "w-title", "A title"); gap(blank(draft.objective), "w-why", "Why you need it"); gap(blank(draft.scope), "w-limits", "The limits: what may change, and what may not");
  const names = deliverables.map(item => item.name.trim()), project = task?.materials.some(item => item.kind === "repository");
  gap(deliverables.some(item => item.format === "change-set") && !project, "w-project", "The project that they change");
  gap(work?.access === "participants" && blank(work.summary), "w-about", "What the others may know about the files");
  gap(!deliverables.length || names.includes(""), "w-deliver", "What to deliver"); gap(new Set(names).size !== names.length, "w-deliver", "Two files have the same name");
  const end = Date.parse(draft.submissionDeadline ?? "");
  gap(!Number.isFinite(end), "w-until", "The last day"); gap(end <= now, "w-until", "The last day is over");
  gap(!draft.capacity || outside("capacity", draft.capacity), "w-places", "How many places there are, from 1 to 1,000");
  gap((mode !== "open" && !reservationMinutes) || outside("reservationMinutes", reservationMinutes), "w-hold", "How long somebody has for it, up to 7 days");
  gap(outside("maxHoldMinutes", maxHoldMinutes) || (maxHoldMinutes !== undefined && maxHoldMinutes < (reservationMinutes ?? 30)), "w-more-time", "More time has to be longer than the time from the start");
  gap(outside("cooldownMinutes", cooldownMinutes), "w-pause", "The pause can be up to 1 day");
  gap((mode === "claim" && !maxReservationsPerAccount) || outside("maxReservationsPerAccount", maxReservationsPerAccount), "w-tries", "How often one account can take it"); gap(outside("maxRevisions", maxRevisions), "w-again", "How often they can deliver, up to 10 times");
  gap(!criteria.length, "w-need-new", "How you recognise good work");
  for (const need of criteria) {
    const { id, description, method, config } = need, stored = task?.draft.criteria?.find(item => item.id === id), format = deliverables.find(item => item.name === need.deliverable)?.format, missing = lacks(need);
    const about = description.trim() ? ` for “${description.trim().length > 40 ? `${description.trim().slice(0, 38)}…` : description.trim().replace(/\.$/, "")}”` : "";
    gap(blank(description), `w-need-${id}`, "What a requirement asks for");
    if (method === PERSON) continue;
    const gone = filesOf(need).filter(name => !task?.inputs.some(item => item.name === name));
    if (deliverables.length && !fits(checks, method, format)) gap(true, `w-need-${id}-by`, `Another check${about || ", because this one cannot read the file"}`);
    else if (able(checks, method)?.available === false) gap(true, `w-need-${id}-by`, `Another check${about}, because this one is not possible here`);
    else if (missing) gap(true, `w-need-${id}-set`, missing);
    else if (gone.length) gap(true, `w-need-${id}-set`, `The file ${gone[0]}`);
    // The server knows every rule of a setting, so what it says counts for exactly the settings that it saw.
    else if (stored?.unfinished && same(stored.config, config) && stored.method === method) gap(true, `w-need-${id}-set`, `The check${about}: ${lower(stored.unfinished)}`);
  }
  for (const { name, format } of deliverables) gap(criteria.length && name.trim() && !criteria.some(item => item.deliverable === name), "w-need-new", `How you recognise good ${format === "change-set" ? "changes" : name}`);
  if (criteria.some(item => runsCommands(item.method)) && !out.some(item => /-(by|set)$/.test(item.id) || item.id === "w-project")) {
    gap(trial?.state === "done" && trial.problems.length, "w-try", "A check that works on your project"); gap(trial?.state === "queued" || trial?.state === "running", "w-try", "The checks are being tried"); gap(!trial || trial.state === "needed", "w-try", "Trying the checks on your project");
  }
  const decides = criteria.find(item => item.id === selection?.metric);
  gap(!selection?.method, "w-wins", "Who wins"); gap(selection?.method === "sponsor-choice" && blank(selection.rules), "w-rule", "How you choose between good works");
  gap(selection?.method === "best-measured" && checks.length && !(decides && measures(checks, decides.method)), "w-measure", criteria.some(item => measures(checks, item.method)) ? "Which result decides" : "A requirement that Vector measures");
  gap(!draft.reviewHours || outside("reviewHours", draft.reviewHours), "w-decide", "How long you take to decide"); gap(!draft.challengeHours || outside("challengeHours", draft.challengeHours), "w-object", "How long others can object");
  const { primaryReviewerId: first, backupReviewerId: second } = draft, without = canGoWithout(draft, attested);
  if (!first && !second) gap(!without, "w-reviewer-1", "Two reviewers"); else if (!first || !second) gap(true, first ? "w-reviewer-2" : "w-reviewer-1", "The other reviewer"); else gap(first === second, "w-reviewer-2", "Two different reviewers");
  gap(!draft.rewardAtomic || !/^[1-9]\d*$/.test(draft.rewardAtomic), "w-pays", "What it pays");
  return out;
}

/** What stands under the stages while the text is written. */
export function notesFor(draft: AgreementDraft, until: string | null): (string | null)[] {
  const { criteria = [], reviewHours, challengeHours } = draft, machine = criteria.filter(item => item.description.trim() && item.method !== PERSON).length;
  return ["being written", until ? `until ${until}` : "no last day yet", machine ? `${machine} automatic` : "none automatic", decides(draft) ? reviewHours ? `within ${lasting(reviewHours * 60)}` : "no time yet" : "by the checks", challengeHours ? lasting(challengeHours * 60) : "no time yet", draft.rewardAtomic ? "not paid in yet" : "no reward yet"];
}
/** Whether the sponsor has to decide something, or the checks do it alone. */
export const decides = ({ criteria = [], selection }: AgreementDraft) => selection?.method === "sponsor-choice" || criteria.some(item => item.method === PERSON);

/* Where to begin. */

export interface Beginning {
  id: string; /** The rest of "Begin with". */ name: string;
  /** What stands in the empty fields for this kind of work. */ hints: { title: string; why: string; limits: string; rule?: string };
  /** The check that it cannot do without. */ needs?: string; draft: AgreementDraft;
}
const CHANGES = { name: "changes", format: "change-set" as const };
/** How work of a kind usually starts. Every word of it can be changed, and what only the sponsor can know stays empty. */
export const BEGINNINGS: Beginning[] = [
  { id: "change", name: "a change to a project", hints: { title: "What should be different?", why: "What happens now, and what should happen instead?", limits: "Which parts may change? What has to keep working?" },
    draft: { deliverables: [CHANGES, { name: "notes.md", format: "markdown" }], selection: { method: "sponsor-choice", rules: "The simplest of the correct changes wins." },
      criteria: [{ id: "behaviour", method: PERSON, deliverable: "changes", description: "It does what is described above, and new tests cover it." }, { id: "scope", method: PERSON, deliverable: "changes", description: "Nothing else is different, and the existing tests still pass." },
        { id: "notes", method: "document-structure@1", deliverable: "notes.md", description: "The notes explain the cause and the solution.", config: { requiredHeadings: ["Cause", "Solution"], minWords: 20 } }] } },
  { id: "tests", name: "a fix that your tests prove", needs: "repository-tests@1", hints: { title: "What has to be fixed?", why: "What happens now, and what should happen instead? Which tests fail?", limits: "Which parts may change? The tests have to stay as they are." },
    draft: { deliverables: [CHANGES], selection: { method: "first-valid" }, reviewHours: 24,
      criteria: [{ id: "tests", method: "repository-tests@1", deliverable: "changes", description: "All tests pass, and nobody changed them.", config: { environment: "node", commands: ["npm test"], timeoutSeconds: 300, protected: ["test", "package.json"] } }] } },
  { id: "score", name: "the best result", needs: "score@1", hints: { title: "What should be better?", why: "What is the problem? What does the program read, and what does it print?", limits: "Which parts may change? Which rules does a solution have to follow?" },
    draft: { deliverables: [CHANGES], selection: { method: "best-measured", metric: "score", direction: "max" }, reviewHours: 24, participation: { mode: "open", reservationMinutes: 1440, maxRevisions: 5 },
      criteria: [{ id: "score", method: "score@1", deliverable: "changes", description: "It is better than what we have.", config: { environment: "node", run: { command: "" }, scorer: { command: "", files: [], example: "" }, timeoutSeconds: 300 } }] } },
  { id: "data", name: "data from a file", hints: { title: "What do you want to know?", why: "What is in the file, and what will the result be used for?", limits: "What counts and what does not? What happens with duplicates and with rows that are broken?" },
    draft: { deliverables: [{ name: "summary.json", format: "json" }], selection: { method: "first-valid" }, reviewHours: 24,
      criteria: [{ id: "form", method: "json-schema@1", deliverable: "summary.json", description: "It has the form that our program reads.", config: { schema: schemaOf({ many: true, names: [] }) } }, { id: "answer", method: "output-match@1", deliverable: "summary.json", description: "Every number is right.", config: { ignoreOrder: true } }] } },
  { id: "table", name: "a clean table", hints: { title: "Which table do you need?", why: "What is wrong with the table now, and who will use it?", limits: "Which rows may be left out? What may nobody change?" },
    draft: { deliverables: [{ name: "clean.csv", format: "csv" }], selection: { method: "first-valid" }, reviewHours: 24,
      criteria: [{ id: "form", method: "csv-schema@1", deliverable: "clean.csv", description: "Every row has the form that we need.", config: { columns: [{ name: "id", type: "integer", unique: true }] } }] } },
  { id: "text", name: "a text", hints: { title: "Which text do you need?", why: "What is it about, who reads it, and where?", limits: "What has to be in it? What may not be in it?" },
    draft: { deliverables: [{ name: "text.md", format: "markdown" }], selection: { method: "sponsor-choice", rules: "The one that is understood fastest wins." },
      criteria: [{ id: "length", method: "document-structure@1", deliverable: "text.md", description: "It is neither too long nor too short.", config: { minWords: 300, maxWords: 600 } }, { id: "clear", method: PERSON, deliverable: "text.md", description: "Somebody without our knowledge understands it." }] } },
  { id: "research", name: "research", hints: { title: "Which question should be answered?", why: "What will the answer be used for? What do you know already?", limits: "What belongs to it and what does not? Which sources count?" },
    draft: { deliverables: [{ name: "report.md", format: "markdown" }, { name: "sources.zip", format: "file" }], selection: { method: "sponsor-choice", rules: "The best supported recommendation wins." },
      criteria: [{ id: "structure", method: "document-structure@1", deliverable: "report.md", description: "It has a summary, findings, a recommendation and sources.", config: { requiredHeadings: ["Summary", "Findings", "Recommendation", "Sources"], minWords: 300 } },
        { id: "supported", method: PERSON, deliverable: "report.md", description: "Its sources support what it says, and the recommendation follows from the findings." }, { id: "sources", method: PERSON, deliverable: "sources.zip", description: "It holds everything that is needed to check the findings." }] } },
  { id: "design", name: "a design", hints: { title: "What should be designed?", why: "What is it for, who sees it, and where: on paper, on a phone, from across a street?", limits: "Which size and which colours? What may not appear?" },
    draft: { deliverables: [{ name: "design.png", format: "file" }, { name: "source-files.zip", format: "file" }], selection: { method: "sponsor-choice", rules: "The one that is understood fastest wins. Between equals, the simpler one." },
      criteria: [{ id: "small", method: PERSON, deliverable: "design.png", description: "People understand it in the smallest size that we use." }, { id: "fits", method: PERSON, deliverable: "design.png", description: "It keeps to the size, the colours and the other limits." }, { id: "editable", method: PERSON, deliverable: "source-files.zip", description: "We can change it ourselves." }] } },
  { id: "patch", name: "a patch for single files", needs: "node-test@1", hints: { title: "What has to be fixed?", why: "What happens now, and what should happen instead?", limits: "Which file may change? The tests have to stay as they are." },
    draft: { deliverables: [{ name: "fix.patch", format: "unified-diff" }], selection: { method: "first-valid" }, reviewHours: 24, criteria: [{ id: "tests", method: "node-test@1", deliverable: "fix.patch", description: "All tests pass.", config: { timeoutSeconds: 30 } }] } },
];
/** The beginnings whose checks this Vector can do. */
export const beginningsFor = (checks: Able[]) => BEGINNINGS.filter(item => !item.needs || able(checks, item.needs)?.available);
/** Which of them a draft looks like, for the hints in its empty fields. */
export const beginningOf = (draft: AgreementDraft) => BEGINNINGS.find(item => same(item.draft.deliverables, draft.deliverables) && item.draft.criteria!.every(need => draft.criteria?.some(each => each.id === need.id))) ?? null;
export function begun(draft: AgreementDraft, from: Beginning, environments: string[]): AgreementDraft {
  const start = structuredClone(from.draft), criteria = start.criteria!.map(item => { const settings = recordOf(item.config); return environments.length && "environment" in settings && !environments.includes(String(settings.environment)) ? { ...item, config: { ...settings, environment: environments[0] } } : item; });
  return { ...draft, ...start, criteria, participation: start.participation ?? draft.participation };
}

/** Nobody wrote anything yet. */
export const isUntouched = (draft: AgreementDraft) => !draft.title && isOpen(draft);
/** There is a title at most, so any kind of work can still begin here. A first sentence comes from the first steps of a new account. */
const isOpen = (draft: AgreementDraft) => !draft.objective && !draft.scope && !draft.criteria?.length && !draft.deliverables?.length;
/** Whether to offer the beginnings: until somebody has written what one of them would replace. */
export const canBegin = (draft: AgreementDraft) => isOpen(draft) || (!draft.objective && !draft.scope && beginningOf(draft) !== null);
/** A follow-up starts with the work that was accepted. If that was a project, the next one is a change to it. */
export const continued = (task: SponsoredTaskDetail): AgreementDraft => {
  const change = task.materials.some(item => item.kind === "repository") && BEGINNINGS[0].draft;
  return { ...BLANK, ...(change ? structuredClone(change) : {}), ...task.draft };
};
/** A new agreement that already has a number, but in which nothing was written yet. */
export const isUnwritten = (task: SponsoredTaskDetail) => task.state === "draft" && Boolean(task.continues) && !task.draft.deliverables;

/** How the files of a check are kept from everybody: text up to 1 MB, because only checks read them. */
export const canHide = (name: string, bytes: number) => textOf(name) !== null && bytes <= 1024 * 1024;
const PLAIN = /\.(txt|m?[jt]sx?|cjs|py|go|rs|java|rb|sh|sql|ya?ml|toml|xml|html|css|log)$/i;
/** The kind of a text file that checks can read. Null for every other file. */
export const textOf = (name: string) => { const kind = kindOf(name); return kind !== "file" && !isLarge(kind) ? kind as Exclude<DeliverableFormat, "change-set" | "file"> : PLAIN.test(name) ? "text" as const : null; };

export const placesText = (capacity: number) => count(capacity, "place");

/**
 * Who can read what while the agreement is open. It never sounds more private than it is: as long as Vector has not said whether visitors
 * can read, it names the larger circle.
 */
export function whoReads(access: "open" | "participants" | undefined, files: boolean, browsing: boolean | undefined): string {
  const text = `${browsing === false ? "Anybody with an account" : "Anybody on the internet"} can read this text while it is open`;
  if (!files) return `${text}. What only the participants may see does not belong here: put it into a file, and say there who can open it.`;
  return access === "participants" ? `${text}. The files are only for people who take part.` : `${text}, and ${browsing === false ? "open the files too" : "anybody with an account can open the files too"}. Where the files stand you can keep them for the participants.`;
}
