import { PilotError } from "../platform/errors.ts";
import { object, onlyKeys } from "../platform/request.ts";
import { parseStrictJson } from "../platform/canonical.ts";
import { isLarge } from "../work/formats.ts";
import { ARTIFACT_FORMATS, CRITERION_METHODS, DELIVERABLE_FORMATS, PARTICIPATION_MODES, SELECTION_METHODS, type AgreementDraft, type ArtifactFormat } from "./types.ts";
import { automatedCriterion } from "./evaluation.ts";
import { adapter } from "../verification/adapters.ts";
import { sandboxConfigured } from "../verification/profile.ts";
import { DEFAULT_RESERVATION_MINUTES, deployableProfile, localChainHost, registeredProfile, TERM_LIMITS } from "./policies.ts";

const fields = ["title", "objective", "scope", "capacity", "submissionDeadline", "reviewHours", "challengeHours", "primaryReviewerId", "backupReviewerId", "rewardAtomic", "deliverables", "criteria", "selection", "participation", "work"];
export const identifier = /^[a-zA-Z0-9_-]{1,80}$/;
const safeFilename = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
const address = /^0x[0-9a-fA-F]{40}$/;

function invalid(message: string): never { throw new PilotError(400, message); }

function text(value: unknown, field: string, max: number, pattern?: RegExp): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0") || (pattern && !pattern.test(value))) {
    invalid(`Provide a valid ${field}.`);
  }
  return value.trim();
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) invalid(`Set ${field} from ${min} to ${max}.`);
  return value;
}

function choice<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) invalid(`Unsupported ${field}.`);
  return value as T;
}

function list<T>(value: unknown, field: string, parse: (item: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value) || value.length > 20) invalid(`Provide up to 20 ${field}.`);
  return value.map(item => parse(object(item)));
}

/** Text that the sponsor may still have to write. A draft can be saved without it, and `completeDraft` asks for it. */
const unwritten = (value: unknown) => value === undefined || (typeof value === "string" && !value.trim());

/**
 * The settings of a check. They have to be usable, unless whoever writes them says with `unfinished` that they are not done. The draft then
 * keeps them as they are, together with what is wrong, and `completeDraft` refuses it.
 */
function checkSettings(id: string, method: typeof CRITERION_METHODS[number], { config: raw, unfinished }: Record<string, unknown>): { config?: unknown; unfinished?: string } {
  const refuse = (message: string) => invalid(`Criterion ${id} (${method}): ${message}`);
  if (unfinished !== undefined && typeof unfinished !== "string") refuse("unfinished must be a text.");
  const stored = raw === undefined ? "" : JSON.stringify(raw);
  if (stored.length > 40000) refuse("Configuration may be at most 40 KB.");
  try {
    const config = adapter(method).config(raw);
    return config === undefined ? {} : { config };
  } catch (error) {
    const { message } = error as Error;
    // The database cannot store a NUL character.
    if (!unfinished || stored.includes("\\u0000")) refuse(message);
    return { ...(raw === undefined ? {} : { config: raw }), unfinished: message.slice(0, 500) };
  }
}

/** Refuses what no agreement could hold. A draft may be unfinished, so what is missing is refused by `completeDraft`. */
export function draftInput(value: unknown): AgreementDraft {
  const raw = object(value);
  onlyKeys(raw, fields);
  const draft: AgreementDraft = {};
  for (const [key, limit] of [["title", 160], ["objective", 8000], ["scope", 8000]] as const) {
    if (!unwritten(raw[key])) draft[key] = text(raw[key], key, limit);
  }
  for (const key of ["primaryReviewerId", "backupReviewerId"] as const) {
    if (raw[key] !== undefined) draft[key] = text(raw[key], key, 80, identifier);
  }
  if (raw.capacity !== undefined) draft.capacity = integer(raw.capacity, "capacity", ...TERM_LIMITS.capacity);
  for (const key of ["reviewHours", "challengeHours"] as const) {
    if (raw[key] !== undefined) draft[key] = integer(raw[key], key === "reviewHours" ? "the sponsor's review window (reviewHours)" : "the challenge window (challengeHours)", ...TERM_LIMITS[key]);
  }
  if (raw.submissionDeadline !== undefined) {
    const value = text(raw.submissionDeadline, "submission deadline", 24, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    const parsed = new Date(value);
    if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString() !== value) invalid("Use a valid UTC submission deadline.");
    draft.submissionDeadline = value;
  }
  if (raw.rewardAtomic !== undefined) {
    const amount = text(raw.rewardAtomic, "reward in token base units", 39, /^[1-9]\d*$/);
    if (BigInt(amount) >= BigInt(2) ** BigInt(128)) invalid("Reward exceeds the supported amount.");
    draft.rewardAtomic = amount;
  }
  if (raw.deliverables !== undefined) draft.deliverables = list(raw.deliverables, "deliverables", item => {
    onlyKeys(item, ["name", "format"]);
    return { name: text(item.name, "deliverable name", 100, safeFilename), format: choice(item.format, DELIVERABLE_FORMATS, "deliverable format") };
  });
  if (raw.criteria !== undefined) draft.criteria = list(raw.criteria, "criteria", item => {
    onlyKeys(item, ["id", "description", "method", "deliverable", "config", "unfinished"]);
    const id = text(item.id, "criterion ID", 80, identifier);
    const method = choice(item.method, CRITERION_METHODS, "criterion method version");
    const settings = checkSettings(id, method, item);
    return {
      id, description: unwritten(item.description) ? "" : text(item.description, "criterion description", 2000), method,
      deliverable: text(item.deliverable, "criterion deliverable", 100, safeFilename), ...settings,
    };
  });
  if (raw.selection !== undefined) {
    const selection = object(raw.selection);
    const method = choice(selection.method, SELECTION_METHODS, "selection method");
    if (method === "sponsor-choice") {
      onlyKeys(selection, ["method", "rules"]);
      draft.selection = { method, ...(unwritten(selection.rules) ? {} : { rules: text(selection.rules, "sponsor selection rules", 2000) }) };
    } else if (method === "best-measured") {
      onlyKeys(selection, ["method", "metric", "direction"]);
      draft.selection = { method, ...(unwritten(selection.metric) ? {} : { metric: text(selection.metric, "ranking metric", 80, identifier) }),
        ...(selection.direction === undefined ? {} : { direction: choice(selection.direction, ["min", "max"] as const, "ranking direction") }) };
    } else {
      onlyKeys(selection, ["method"]);
      draft.selection = { method };
    }
  }
  if (raw.participation !== undefined) {
    const limits = object(raw.participation);
    onlyKeys(limits, ["mode", "maxReservationsPerAccount", "cooldownMinutes", "reservationMinutes", "maxHoldMinutes", "maxRevisions"]);
    const participation: NonNullable<AgreementDraft["participation"]> = {};
    if (limits.mode !== undefined && limits.mode !== null) participation.mode = choice(limits.mode, PARTICIPATION_MODES, "way to take part");
    for (const [key, field] of [["maxReservationsPerAccount", "reservations per account"], ["cooldownMinutes", "re-reservation cool-down in minutes"], ["reservationMinutes", "reservation duration in minutes"],
      ["maxHoldMinutes", "longest total reservation in minutes"], ["maxRevisions", "submissions per participant"]] as const) {
      const [least, most] = TERM_LIMITS[key];
      if (limits[key] !== undefined && limits[key] !== null) participation[key] = integer(limits[key], field, least, most);
    }
    draft.participation = participation;
  }
  if (raw.work !== undefined) {
    const work = object(raw.work);
    onlyKeys(work, ["access", "summary", "runtime", "setup", "test"]);
    draft.work = { access: choice(work.access, ["open", "participants"] as const, "material access") };
    for (const [key, limit] of [["summary", 2000], ["runtime", 200], ["setup", 1000], ["test", 1000]] as const) {
      if (work[key] !== undefined && work[key] !== "") draft.work[key] = text(work[key], `work ${key}`, limit);
    }
  }
  return draft;
}

/** Refuses terms that contradict each other. */
function checkParticipation({ capacity, participation = {}, selection }: Pick<AgreementDraft, "capacity" | "participation" | "selection">) {
  const { mode = "open", reservationMinutes, maxHoldMinutes, maxReservationsPerAccount, cooldownMinutes } = participation;
  if (maxHoldMinutes !== undefined && maxHoldMinutes < (reservationMinutes ?? DEFAULT_RESERVATION_MINUTES)) invalid("The longest total reservation cannot be shorter than one reservation.");
  if (mode === "open") return;
  if (capacity !== 1) invalid("With one participant at a time, the task has exactly one slot.");
  if (selection!.method !== "first-valid") invalid("With one participant at a time there is nothing to rank or choose from. Accept the first submission that meets every requirement (first-valid).");
  if (!reservationMinutes) invalid("Say how long a participant may keep the task before submitting.");
  if (mode === "claim" && !maxReservationsPerAccount) invalid("Say how often one account may claim the task. Otherwise one account could keep it from everybody else.");
  if (mode === "assigned" && (maxReservationsPerAccount || cooldownMinutes)) invalid("The sponsor chooses each participant, so limits per account do not apply.");
}

/** `attestor`: whether the deployment has one, which is what lets an objective agreement do without reviewers. */
export function completeDraft(draft: AgreementDraft, attestor = false) {
  const { title, objective, scope, capacity, submissionDeadline, reviewHours, challengeHours,
    primaryReviewerId, backupReviewerId, rewardAtomic, deliverables, criteria, selection, participation, work } = draft;
  if (!title || !objective || !scope || !capacity || !submissionDeadline || !reviewHours || !challengeHours
    || !rewardAtomic || !deliverables?.length || !criteria?.length || !selection) {
    invalid("Complete the brief, deliverables, criteria, schedule, selection and reward before committing.");
  }
  const silent = criteria.find(item => !item.description);
  if (silent) invalid(`Criterion ${silent.id}: say what a submission has to meet.`);
  const unfinished = criteria.find(item => item.unfinished);
  if (unfinished) invalid(`Criterion ${unfinished.id} (${unfinished.method}): ${unfinished.unfinished}`);
  if (selection.method === "sponsor-choice" && !selection.rules) invalid("Say how you will choose the winner. Participants read it before they start, and can contest a choice that does not follow it.");
  if (selection.method === "best-measured" && !selection.direction) invalid("Say whether the lowest or the highest result wins.");
  if (Date.parse(submissionDeadline) <= Date.now()) invalid("Set a future submission deadline.");
  const human = criteria.some(item => item.method === "sponsor-review@1") || selection.method === "sponsor-choice";
  if (Boolean(primaryReviewerId) !== Boolean(backupReviewerId)) invalid("Appoint two reviewers, or none.");
  if (!primaryReviewerId && human) invalid("Appoint two reviewers. Somebody independent must be able to rule on decisions that people make.");
  if (!primaryReviewerId && !attestor) invalid("Appoint two reviewers. This deployment has no attestor, so nobody else could sign the outcome.");
  if (primaryReviewerId && primaryReviewerId === backupReviewerId) invalid("Appoint two different reviewers.");
  const names = new Set(deliverables.map(item => item.name));
  if (names.size !== deliverables.length || new Set(criteria.map(item => item.id)).size !== criteria.length) invalid("Deliverable names and criterion IDs must be unique.");
  if (criteria.some(item => !names.has(item.deliverable)) || deliverables.some(item => !criteria.some(criterion => criterion.deliverable === item.name))) {
    invalid("Link each criterion to a deliverable and cover every deliverable.");
  }
  for (const criterion of criteria) {
    const { capabilities } = adapter(criterion.method);
    const format = deliverables.find(item => item.name === criterion.deliverable)!.format;
    if (isLarge(format) && criterion.method !== "sponsor-review@1" && !(capabilities.formats as readonly string[]).includes(format)) {
      invalid(`Criterion ${criterion.id}: ${criterion.method} cannot check ${format === "file" ? "a file of any type. Use human review for it." : "repository changes. Use repository tests, program output, a score or human review."}`);
    }
    if (criterion.method !== "sponsor-review@1" && !(capabilities.formats as readonly string[]).includes(format)) invalid(`Criterion ${criterion.id}: ${criterion.method} accepts ${capabilities.formats.join(", ")} deliverables, not ${format}.`);
    if (criterion.method === "document-structure@1" && format !== "markdown" && (criterion.config as { requiredHeadings?: string[] })?.requiredHeadings) {
      invalid(`Criterion ${criterion.id}: required headings need a Markdown deliverable.`);
    }
    if (capabilities.executesSubmission && !sandboxConfigured()) {
      invalid(`Criterion ${criterion.id}: ${criterion.method} needs an execution sandbox that this deployment does not provide.`);
    }
  }
  if (work?.access === "participants" && !work.summary) invalid("Describe the materials so that people can judge the work before reserving, or make them open.");
  if (selection.method === "best-measured" && !criteria.some(criterion => criterion.id === selection.metric && adapter(criterion.method).capabilities.metric)) {
    invalid("Name the criterion whose result decides. Its check has to measure something.");
  }
  checkParticipation({ capacity, participation, selection });
  return { title, objective, scope, capacity, submissionDeadline, reviewHours, challengeHours,
    primaryReviewerId, backupReviewerId, rewardAtomic, deliverables, criteria, selection, participation, work };
}

/** Commit-time check that every input a criterion depends on is a committed text input of the task. */
export function checkCriterionInputs(criteria: NonNullable<AgreementDraft["criteria"]>, inputs: { name: string; format: ArtifactFormat }[]) {
  for (const criterion of criteria) {
    const definition = adapter(criterion.method);
    for (const name of definition.inputNames?.(definition.config(criterion.config)) ?? []) {
      if (!inputs.some(input => input.name === name)) invalid(`Criterion ${criterion.id} needs the committed input ${name}. Attach it before committing.`);
    }
  }
}

export function inputMetadata(name: string | null, format: string | null, visibility: string | null = null): { name: string; format: ArtifactFormat; visibility: "public" | "hidden" } {
  return { name: text(name, "attachment name", 100, safeFilename), format: choice(format, ARTIFACT_FORMATS, "attachment format"),
    visibility: visibility === null || visibility === "" ? "public" : choice(visibility, ["public", "hidden"] as const, "attachment visibility") };
}

export function validateInputContent(content: Buffer, format: ArtifactFormat) {
  if (!content.length) invalid("Attach a nonempty file.");
  if (automatedCriterion("artifact-format@1", format, content).status !== "passed") invalid(`Attach valid UTF-8 ${format} content.`);
}

/**
 * The deployment's settlement profile: which registered profile it runs and where its contract and token are.
 * The disclosed settlement rules come from the registry in policies.ts, so they cannot drift from the code.
 */
export function settlementProfile(source = process.env.VECTOR_COMPETITIVE_SETTLEMENT_PROFILE) {
  if (!source) return null;
  let earlier = false;
  try {
    if (Buffer.byteLength(source) > 4096) throw new Error();
    const raw = object(parseStrictJson(source));
    onlyKeys(raw, ["id", "version", "chainId", "contractAddress", "tokenAddress", "attestor"]);
    const chainId = raw.chainId;
    if (chainId !== 31337 && chainId !== 84532) throw new Error();
    // The disposable local chain runs in production only where the deployment hosts it (VECTOR_LOCAL_CHAIN_HOST).
    if (process.env.NODE_ENV === "production" && chainId === 31337 && process.env.VECTOR_E2E_MODE !== "true" && !localChainHost()) throw new Error();
    const named = { id: text(raw.id, "settlement profile ID", 80, identifier), version: integer(raw.version, "settlement profile version", 1, 1000), chainId };
    const registered = deployableProfile(named);
    if (!registered) { earlier = registeredProfile(named) !== null; throw new Error(); }
    const contractAddress = text(raw.contractAddress, "contract address", 42, address).toLowerCase();
    const tokenAddress = text(raw.tokenAddress, "token address", 42, address).toLowerCase();
    if ([contractAddress, tokenAddress].includes(`0x${"0".repeat(40)}`) || contractAddress === tokenAddress) throw new Error();
    // Signs established outcomes of new agreements (worker/attestor.ts). Without one, outcomes wait for reviewers or the sponsor.
    const attestor = raw.attestor === undefined || raw.attestor === null ? null : text(raw.attestor, "attestor address", 42, address).toLowerCase();
    if (attestor && [contractAddress, tokenAddress, `0x${"0".repeat(40)}`].includes(attestor)) throw new Error();
    const { label: _label, confirmations: _confirmations, ...rules } = registered;
    return { ...rules, contractAddress, tokenAddress, attestor };
  } catch {
    throw new PilotError(503, earlier ? "The deployment's settlement profile names the escrow of an earlier release. Agreements made with it are still settled, but new ones need the current escrow: see \"Upgrading\" in docs/DEPLOYMENT.md."
      : "The deployment's competitive settlement profile is invalid.");
  }
}
