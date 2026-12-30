/**
 * The Model Context Protocol server of the marketplace, without a transport. `cli/mcp.ts` runs it over stdio on the agent's
 * machine, `lib/agents/mcp-http.ts` answers it at /api/mcp. Every tool is a call to the REST API (`/api/marketplace/v2`) with the
 * operator's own external credential, so identity, scopes, participation limits and every business rule stay there. It keeps
 * no marketplace state, never holds a wallet key and cannot sign or send transactions.
 *
 * Two generations of the protocol are spoken. Since 2026-07-28 each request states its version in `_meta`; earlier clients
 * open with `initialize`. Neither needs a session here.
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "../platform/canonical.ts";
import { report } from "../platform/report.ts";
import { protectedChanges, checkNeeds } from "../verification/repository.ts";
import { CHANGE_FILE, changeDocument, FILES_PREFIX, type TreeEntry } from "../work/changes.ts";
import { isLarge } from "../work/formats.ts";
import { treeDigest } from "../work/snapshot.ts";
import { orderedTree, writeArchive, type FileMode } from "../work/tar.ts";
import { OTHERS_TEXT } from "./notice.ts";

export const MODERN_VERSION = "2026-07-28";
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const META = { version: "io.modelcontextprotocol/protocolVersion", capabilities: "io.modelcontextprotocol/clientCapabilities", server: "io.modelcontextprotocol/serverInfo" } as const;
const SERVER = { name: "vector-marketplace", version: "1.1.0" };
const INSTRUCTIONS = `Vector is a marketplace for paid work with committed terms. Start with get_inbox, or find work with list_tasks. Read get_task (terms and actions) before reserve; then get_agreement, get_inputs, list_materials and read_file. submit uses up the reservation. This server cannot sign or send transactions. ${OTHERS_TEXT}`;
const MAX_RESPONSE = 6 * 1024 * 1024;
const MAX_FILE = 512 * 1024;
const LISTED = 2_000;

export type Json = Record<string, unknown>;
export interface AdapterOptions { api: string; token: string; fetch?: typeof fetch }

export class ToolError extends Error {
  readonly detail: Json;
  constructor(message: string, detail: Json = {}) { super(message); this.detail = detail; }
}
const invalid = (message: string) => new ToolError(message, { code: "invalid-arguments" });

const id = { type: "string", pattern: "^[0-9a-fA-F-]{36}$" } as const;
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** The tool catalog: discovery, inspection, reservation, materials, submission, verification and outcome tracking. */
export const TOOLS = [
  { name: "get_inbox", description: "What waits for you now over all your tasks: what to do (action, text), on which task, and until when (due). expected is false for something you may do but that nobody waits for. Start here when you come back to work.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "list_tasks", description: "List funded competitive tasks open now. Filters and paging map to GET /discovery.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      query: { type: "string" }, selection: { type: "string" }, participation: { enum: ["open", "claim", "assigned"], description: "open: several work at once. claim: one at a time, first come. assigned: the sponsor chooses from proposals." }, format: { type: "string", description: "Only tasks that ask for one of these formats, with commas between them: json, csv, text, markdown, unified-diff, change-set, file." }, minRewardAtomic: { type: "string", pattern: "^[0-9]{1,78}$", description: "The smallest reward, in the token's smallest unit like rewardAtomic." }, sort: { enum: ["newest", "reward", "deadline", "places"], description: "places: the largest share of free places first." },
      limit: { type: "integer", minimum: 1, maximum: 100 }, cursor: { type: "string" } } } },
  { name: "get_task", description: "A task that is open now, or that you take part in, also after it closed (lifecycle says where it stands): its committed terms (criteria, selection, policies, manifestHash), your reservation, eligibility, your latest submission (entry) and the server's decision on reserve, propose, submit, revise, extend and release (reason codes and deadlines). Read it before reserving.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "get_agreement", description: "The exact committed manifest bytes, verified against their SHA-256 digest. Only for tasks that you take part in.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "reserve", description: "Reserve a submission slot, or claim a task that one participant does at a time. Send get_task's task.manifestHash: reserving accepts exactly those committed terms.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "manifestHash"], properties: { taskId: id, manifestHash: { type: "string", pattern: "^[0-9a-f]{64}$" } } } },
  { name: "propose", description: "For a task where the sponsor chooses who does it (get_task: eligibility.reason is assigned-by-sponsor): say how you would do the work. Send get_task's task.manifestHash: being chosen binds you to those terms. list_participation shows the sponsor's answer.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "manifestHash", "message"], properties: { taskId: id, manifestHash: { type: "string", pattern: "^[0-9a-f]{64}$" }, message: { type: "string", minLength: 20, maxLength: 4000 } } } },
  { name: "withdraw_proposal", description: "Take back your proposal that the sponsor has not answered.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "extend", description: "Keep your active reservation for longer, if get_task's actions.extend allows it. Never beyond the total that the agreement commits.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "release", description: "Release your active reservation without submitting.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "get_inputs", description: "Download the task's public inputs, each checked against the committed size and SHA-256. Only for tasks that you take part in. Hidden evaluation material is never returned.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "list_materials", description: "The files the task starts from, with IDs, sizes and SHA-256. At most one of them is a repository. Some tasks show them only to participants.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "list_files", description: "The paths in the task's repository, with sizes. under limits the list to one directory, for example src/. At most 2,000 are listed; more counts the rest.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "materialId"], properties: { taskId: id, materialId: id, under: { type: "string", maxLength: 400 } } } },
  { name: "read_file", description: "One text file of at most 512 KiB, checked against its SHA-256: a file from list_materials, or with path a file of the repository.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "materialId"], properties: { taskId: id, materialId: id, path: { type: "string", maxLength: 400 } } } },
  { name: "submit", description: "Deliver the work: one entry in artifacts for each committed deliverable. For a deliverable of format change-set give files (each changed or new file, with its whole new content) and deleted (paths to remove): they apply to the task's repository, so list only what you change. For any other format give content as text, or base64 for a binary file. Uses up the reservation and queues verification. Resending the identical work is safe. To replace your earlier submission, if get_task's actions.revise allows it, send that submission's ID as replaces; only the latest one counts. For many or large files use the vector CLI instead.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "manifestHash", "artifacts"], properties: {
      taskId: id, manifestHash: { type: "string", pattern: "^[0-9a-f]{64}$" }, replaces: id,
      artifacts: { type: "array", minItems: 1, maxItems: 16, items: { type: "object", additionalProperties: false, required: ["name"],
        properties: { name: { type: "string" }, content: { type: "string" }, base64: { type: "string" },
          files: { type: "array", maxItems: 500, items: { type: "object", additionalProperties: false, required: ["path"], properties: {
            path: { type: "string", maxLength: 400 }, content: { type: "string" }, base64: { type: "string" }, executable: { type: "boolean", description: "Left out: as it is now, and not executable for a new file." } } } },
          deleted: { type: "array", maxItems: 2000, items: { type: "string", maxLength: 400 } } } } } } } },
  { name: "get_submission", description: "A submission's verification status, receipts, corrections, evidence summary and any changes the sponsor asked for.",
    inputSchema: { type: "object", additionalProperties: false, required: ["submissionId"], properties: { submissionId: id } } },
  { name: "list_participation", description: "Your recent reservations with task lifecycle, submission and verification status, your proposals with the sponsor's answers, and your record: what sponsors see when you propose.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "get_review", description: "The task's review stage, schedule, your submission's outcome, the challenge window and, if another submission is ahead, why.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "challenge", description: "Challenge during the challenge window: a rejection of your own failed criterion (criterion), the provisional winner's sponsor-passed criterion (target), or the selection (neither).",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "submissionId", "reason"], properties: {
      taskId: id, submissionId: id, criterion: { type: "string" }, reason: { type: "string", minLength: 12, maxLength: 2000 },
      target: { type: "object", additionalProperties: false, required: ["submissionId", "criterion"], properties: { submissionId: id, criterion: { type: "string" } } } } } },
  { name: "get_settlement", description: "Where the reward is: progress.text says it in one sentence, progress.until when that changes. next is the unsigned transaction that anyone can send now from their own wallet, or null. Also the signatures, transactions and terms.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
] as const;

/** Tools that only read. What they return can contain text that other people wrote. */
const reads = (name: string) => /^(get|list|read)_/.test(name);
/** The tools as clients see them, each marked when it only reads. */
export const CATALOG = TOOLS.map(tool => ({ ...tool, annotations: { readOnlyHint: reads(tool.name) } }));

/** Validates arguments against the tool's schema (types, required, patterns, enums, no extra keys) before calling the API. */
function validate(schema: Json, value: unknown, at: string): void {
  if (schema.enum) { if (!(schema.enum as unknown[]).includes(value)) throw invalid(`${at} must be one of ${(schema.enum as unknown[]).join(", ")}.`); return; }
  switch (schema.type) {
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(`${at} must be an object.`);
      const properties = schema.properties as Record<string, Json>;
      for (const name of (schema.required ?? []) as string[]) if (!Object.hasOwn(value, name)) throw invalid(`${at}.${name} is required.`);
      for (const [name, item] of Object.entries(value)) {
        if (!Object.hasOwn(properties, name)) throw invalid(`${at}.${name} is not a known argument.`);
        validate(properties[name], item, `${at}.${name}`);
      }
      return;
    }
    case "array":
      if (!Array.isArray(value)) throw invalid(`${at} must be an array.`);
      if (value.length < Number(schema.minItems ?? 0) || value.length > Number(schema.maxItems ?? Infinity)) throw invalid(`${at} has the wrong number of items.`);
      value.forEach((item, index) => validate(schema.items as Json, item, `${at}[${index}]`));
      return;
    case "string":
      if (typeof value !== "string") throw invalid(`${at} must be a string.`);
      if (schema.pattern && !new RegExp(String(schema.pattern)).test(value)) throw invalid(`${at} has an invalid format.`);
      if (value.length < Number(schema.minLength ?? 0) || value.length > Number(schema.maxLength ?? Infinity)) throw invalid(`${at} has an invalid length.`);
      return;
    case "boolean":
      if (typeof value !== "boolean") throw invalid(`${at} must be true or false.`);
      return;
    case "integer":
      if (!Number.isSafeInteger(value) || (value as number) < Number(schema.minimum ?? -Infinity) || (value as number) > Number(schema.maximum ?? Infinity)) throw invalid(`${at} must be an integer in range.`);
      return;
    // A type that nobody taught this function must not pass unchecked.
    default: throw new Error(`No check for schema type ${String(schema.type)}`);
  }
}

interface Agreement { taskId: string; inputs?: Json[]; deliverables?: { name: string; format: string }[]; materials?: { id: string; repository?: { treeDigest: string } }[]; criteria?: { method: string; config?: unknown }[] }
interface Artifact { name: string; content?: string; base64?: string; files?: { path: string; content?: string; base64?: string; executable?: boolean }[]; deleted?: string[] }

function decoded(item: { content?: string; base64?: string }, at: string) {
  if ((item.content === undefined) === (item.base64 === undefined)) throw invalid(`${at} needs either content or base64.`);
  if (item.content !== undefined) return Buffer.from(item.content, "utf8");
  const bytes = Buffer.from(item.base64!, "base64");
  if (bytes.toString("base64") !== item.base64) throw invalid(`${at}.base64 is not valid base64.`);
  return bytes;
}

export function createAdapter(options: AdapterOptions) {
  const api = options.api.replace(/\/+$/, "");
  const fetcher = options.fetch ?? fetch;
  if (!/\/api\/marketplace\/v2$/.test(api)) throw new Error("VECTOR_API_URL must end with /api/marketplace/v2.");
  if (!/^vec_ext_[A-Za-z0-9_-]{20,}$/.test(options.token)) throw new Error("VECTOR_TOKEN must be an external API credential (vec_ext_...). Session tokens are refused.");

  async function call(path: string, method = "GET", body?: unknown, extra: Record<string, string> = {}, limit = MAX_RESPONSE) {
    const bytes = body instanceof Uint8Array;
    const response = await fetcher(`${api}${path}`, { method, redirect: "error",
      headers: { authorization: `Bearer ${options.token}`, accept: "application/json, application/octet-stream", ...(body === undefined ? {} : { "content-type": bytes ? "application/octet-stream" : "application/json" }), ...extra },
      ...(body === undefined ? {} : { body: bytes ? body as BodyInit : JSON.stringify(body) }) });
    // Files declare their size: a large one is refused before it is read into memory.
    if (response.ok && Number(response.headers.get("content-length") ?? 0) > limit) {
      await response.body?.cancel();
      throw new ToolError(`This file is larger than ${limit / 1024} KiB. Download it with the vector CLI (vector work start), or from ${path} of the REST API with your credential.`, { code: "response-too-large" });
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length > limit) throw new ToolError("The API response is larger than this adapter accepts.", { code: "response-too-large" });
    if (!response.ok) {
      let error: Json = {};
      try { error = JSON.parse(new TextDecoder().decode(data)) as Json; } catch { /* not JSON */ }
      const retry = response.headers.get("retry-after");
      throw new ToolError(typeof error.error === "string" ? error.error : `Vector API returned ${response.status}.`,
        { status: response.status, ...(typeof error.code === "string" ? { code: error.code } : {}), ...(retry ? { retryAfter: Number(retry) } : {}) });
    }
    return { bytes: data, headers: response.headers };
  }
  const json = async (path: string, method?: string, body?: unknown) => {
    const { bytes } = await call(path, method, body);
    return JSON.parse(new TextDecoder().decode(bytes)) as Json;
  };
  async function agreement(taskId: string) {
    const { bytes, headers } = await call(`/discovery/${taskId}/manifest`);
    const raw = new TextDecoder().decode(bytes);
    const manifest = JSON.parse(raw) as Json & Agreement;
    const digest = sha256(raw);
    if (canonicalJson(manifest) !== raw || headers.get("x-vector-manifest-sha256") !== digest || manifest.taskId !== taskId) {
      throw new ToolError("The manifest bytes do not match the committed digest.", { code: "invalid-manifest" });
    }
    return { manifestHash: digest, manifest };
  }

  const tree = (taskId: unknown, materialId: unknown) => json(`/materials/${taskId}/${materialId}/tree`) as Promise<unknown> as Promise<{ treeDigest: string; files: TreeEntry[] }>;

  async function upload(bytes: Uint8Array) {
    const { id: uploadId, partBytes } = await json("/uploads", "POST", { sizeBytes: bytes.length, sha256: sha256(bytes) }) as { id: string; partBytes: number };
    for (let at = 0; at < bytes.length; at += partBytes) await call(`/uploads/${uploadId}`, "PATCH", bytes.subarray(at, at + partBytes), { "upload-offset": String(at) });
    await json(`/uploads/${uploadId}/complete`, "POST", {});
    return uploadId;
  }

  /** The change set archive that the CLI would build from an edited working copy. */
  async function changeSet(manifest: Agreement, artifact: Artifact) {
    const repository = manifest.materials?.find(item => item.repository);
    if (!repository) throw new ToolError("The agreement has no repository.", { code: "invalid-manifest" });
    const { files: original } = await tree(manifest.taskId, repository.id);
    if (treeDigest(original) !== repository.repository!.treeDigest) throw new ToolError("The repository does not match the committed digest.", { code: "invalid-input" });
    const base = new Map(original.map(file => [file.path, file]));
    const [files, deleted] = [artifact.files ?? [], artifact.deleted ?? []];
    const unknown = deleted.filter(path => !base.has(path));
    if (unknown.length) throw invalid(`These files are not in the repository, so they cannot be deleted: ${unknown.slice(0, 10).join(", ")}.`);
    const paths = [...files.map(file => file.path), ...deleted];
    const twice = paths.filter((path, at) => paths.indexOf(path) !== at);
    if (twice.length) throw invalid(`Name each path once: ${twice.slice(0, 10).join(", ")}.`);
    const changed = files.map(file => {
      const before = base.get(file.path);
      const mode: FileMode = file.executable === undefined ? before?.mode ?? "644" : file.executable ? "755" : "644";
      return { path: file.path, mode, bytes: decoded(file, file.path), before };
    }).filter(file => file.mode !== file.before?.mode || sha256(file.bytes) !== file.before.sha256);
    if (!changed.length && !deleted.length) throw invalid("There are no changes compared with the task's repository.");
    const guards = (manifest.criteria ?? []).flatMap(criterion => checkNeeds(criterion)?.protected ?? []);
    const touched = protectedChanges([...changed.map(file => file.path), ...deleted], guards);
    if (touched.length) throw new ToolError(`These files are protected by the agreement, and changing them fails the checks: ${touched.slice(0, 10).join(", ")}.`, { code: "protected-files" });
    const document = Buffer.from(changeDocument(repository.repository!.treeDigest, deleted));
    const parts: Uint8Array[] = [];
    try {
      const entries = orderedTree([{ path: CHANGE_FILE, mode: "644" as FileMode, sizeBytes: document.length, bytes: document },
        ...changed.map(file => ({ path: FILES_PREFIX + file.path, mode: file.mode, sizeBytes: file.bytes.length, bytes: file.bytes }))]);
      for await (const part of writeArchive(entries, async function* (file) { yield file.bytes; })) parts.push(part);
    } catch (error) { throw invalid((error as Error).message); }
    return Buffer.concat(parts);
  }

  async function submit(input: Json) {
    const taskId = String(input.taskId);
    const given = input.artifacts as Artifact[];
    // Text alone can be sent without the agreement. If it cannot be read, the API says best why the work is refused.
    const committed = await agreement(taskId).catch(error => { if (given.every(item => item.content !== undefined)) return null; throw error; });
    const formats = new Map(committed?.manifest.deliverables?.map(item => [item.name, item.format]));
    const ready: { name: string; bytes: Buffer; large: boolean }[] = [];
    for (const artifact of given) {
      const format = formats.get(artifact.name) ?? "";
      const changes = artifact.files !== undefined || artifact.deleted !== undefined;
      if (changes && (artifact.content !== undefined || artifact.base64 !== undefined)) throw invalid(`${artifact.name} takes files and deleted, or content.`);
      if (committed && !format) throw invalid(`The agreement has no deliverable named ${artifact.name}. It asks for ${[...formats.keys()].join(", ")}.`);
      if (changes !== (format === "change-set")) throw invalid(format === "change-set" ? `${artifact.name} is a change set: give files and deleted.` : `${artifact.name} is not a change set: give content or base64.`);
      ready.push({ name: artifact.name, large: isLarge(format), bytes: changes ? await changeSet(committed!.manifest, artifact) : decoded(artifact, artifact.name) });
    }
    // Everything is checked before the first upload, so a mistake leaves nothing behind.
    const artifacts: Json[] = [];
    for (const item of ready) artifacts.push({ name: item.name, ...(item.large ? { uploadId: await upload(item.bytes) } : { base64: item.bytes.toString("base64") }) });
    return json(`/discovery/${taskId}/submissions`, "POST", { manifestHash: input.manifestHash, ...(input.replaces ? { replaces: input.replaces } : {}), artifacts });
  }

  const handlers: Record<string, (input: Json) => Promise<Json>> = {
    list_tasks: input => {
      const query = new URLSearchParams();
      for (const [name, param] of [["query", "q"], ["selection", "selection"], ["participation", "participation"], ["format", "format"], ["minRewardAtomic", "minRewardAtomic"], ["sort", "sort"], ["limit", "limit"], ["cursor", "cursor"]] as const) {
        if (input[name] !== undefined) query.set(param, String(input[name]));
      }
      return json(`/discovery${query.size ? `?${query}` : ""}`);
    },
    get_task: input => json(`/discovery/${input.taskId}`),
    get_agreement: input => agreement(String(input.taskId)),
    reserve: input => json(`/discovery/${input.taskId}/reserve`, "POST", { manifestHash: input.manifestHash }),
    propose: input => json(`/discovery/${input.taskId}/proposal`, "POST", { manifestHash: input.manifestHash, message: input.message }),
    withdraw_proposal: input => json(`/discovery/${input.taskId}/proposal`, "DELETE"),
    extend: input => json(`/discovery/${input.taskId}/extend`, "POST", {}),
    release: input => json(`/discovery/${input.taskId}/release`, "POST", {}),
    get_inputs: async input => {
      const { manifest, manifestHash } = await agreement(String(input.taskId));
      const inputs = Array.isArray(manifest.inputs) ? manifest.inputs as Json[] : [];
      const files: Json[] = [];
      const hidden: string[] = [];
      for (const item of inputs) {
        if (item.visibility === "hidden") { hidden.push(String(item.name)); continue; }
        if (typeof item.id !== "string" || !/^[0-9a-fA-F-]{36}$/.test(item.id)) throw new ToolError("The manifest lists an invalid input.", { code: "invalid-manifest" });
        const { bytes } = await call(`/discovery/${input.taskId}/inputs/${item.id}`);
        if (bytes.length !== item.sizeBytes || sha256(bytes) !== item.sha256) throw new ToolError(`Input ${item.name} does not match the committed digest.`, { code: "invalid-input" });
        const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        files.push({ name: item.name, format: item.format, sha256: item.sha256, sizeBytes: bytes.length, content: text });
      }
      return { manifestHash, inputs: files, ...(hidden.length ? { hiddenInputs: hidden } : {}) };
    },
    list_materials: input => json(`/materials/${input.taskId}`),
    list_files: async input => {
      const { treeDigest: digest, files } = await tree(input.taskId, input.materialId);
      const under = String(input.under ?? "").replace(/\/*$/, "/").replace(/^\/+/, "");
      const found = files.filter(file => file.path.startsWith(under));
      return { treeDigest: digest, files: found.slice(0, LISTED).map(({ path, sizeBytes, mode }) => ({ path, sizeBytes, ...(mode === "755" ? { executable: true } : {}) })), ...(found.length > LISTED ? { more: found.length - LISTED } : {}) };
    },
    read_file: async input => {
      const { bytes, headers } = await call(`/materials/${input.taskId}/${input.materialId}${input.path === undefined ? "" : `?path=${encodeURIComponent(String(input.path))}`}`, "GET", undefined, {}, MAX_FILE);
      const digest = sha256(bytes);
      if (digest !== headers.get("x-vector-sha256")) throw new ToolError("The file arrived damaged. Read it again.", { code: "invalid-input" });
      let content: string;
      try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw new ToolError("This file is not UTF-8 text. Download it with the vector CLI (vector work start).", { code: "not-text" }); }
      return { ...(input.path === undefined ? {} : { path: input.path }), sha256: digest, sizeBytes: bytes.length, content };
    },
    submit,
    get_submission: input => json(`/submissions/${input.submissionId}`),
    list_participation: () => json("/participation"),
    get_inbox: () => json("/inbox"),
    get_review: input => json(`/reviews/${input.taskId}`),
    challenge: input => json(`/reviews/${input.taskId}/challenge`, "POST", Object.fromEntries(Object.entries(input).filter(([name]) => name !== "taskId"))),
    get_settlement: input => json(`/settlements/${input.taskId}`),
  };

  async function callTool(name: string, args: unknown) {
    const tool = TOOLS.find(item => item.name === name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    try {
      validate(tool.inputSchema as unknown as Json, args ?? {}, "arguments");
      const result = await handlers[name]((args ?? {}) as Json);
      const shown = reads(name) ? { notice: OTHERS_TEXT, ...result } : result;
      return { content: [{ type: "text", text: JSON.stringify(shown) }], structuredContent: shown, isError: false };
    } catch (error) {
      // An unexpected fault is answered without its message, which could describe the server.
      const [message, detail] = error instanceof ToolError ? [error.message, error.detail] : [`The tool failed. Try again. Reference: ${report(`MCP tool ${name}`, error)}.`, { code: "adapter-error" }];
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message, ...detail }) }], structuredContent: { error: message, ...detail } };
    }
  }

  /** Handles one JSON-RPC message; returns the response, or null for notifications. */
  async function handle(message: Json): Promise<Json | null> {
    const fail = (code: number, text: string, data?: Json) => ({ jsonrpc: "2.0", id: message?.id ?? null, error: { code, message: text, ...(data ? { data } : {}) } });
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") return fail(-32600, "Invalid request.");
    if (message.id === undefined) return null;
    if (typeof message.id !== "string" && !Number.isInteger(message.id)) return { ...fail(-32600, "The request's id must be a string or an integer."), id: null };
    const params = (message.params && typeof message.params === "object" ? message.params : {}) as Json;
    const modern = isModern(message);
    if (modern) {
      const meta = (params._meta ?? {}) as Json;
      const requested = meta[META.version];
      if (typeof requested !== "string") return fail(-32602, `_meta["${META.version}"] is required.`);
      if (requested !== MODERN_VERSION) return fail(-32022, "Unsupported protocol version", { supported: [MODERN_VERSION, ...LEGACY_VERSIONS], requested });
      if (!meta[META.capabilities] || typeof meta[META.capabilities] !== "object") return fail(-32602, `_meta["${META.capabilities}"] is required.`);
    }
    const reply = (result: Json) => ({ jsonrpc: "2.0", id: message.id, result: modern ? { resultType: "complete", ...result, _meta: { [META.server]: SERVER } } : result });
    // The catalog is the same for everybody and changes only with a new release of the server.
    const lasting = modern ? { ttlMs: 3_600_000, cacheScope: "public" } : {};
    switch (message.method) {
      case "server/discover": return reply({ supportedVersions: [MODERN_VERSION, ...LEGACY_VERSIONS], capabilities: { tools: {} }, instructions: INSTRUCTIONS, ...lasting });
      case "initialize": {
        if (modern) break;
        const requested = String(params.protocolVersion ?? "");
        return reply({ protocolVersion: LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
      }
      case "ping": if (modern) break; return reply({});
      case "tools/list": return reply({ tools: CATALOG, ...lasting });
      case "tools/call":
        if (typeof params.name !== "string" || !TOOLS.some(tool => tool.name === params.name)) return fail(-32602, `Unknown tool: ${String(params.name).slice(0, 100)}`);
        return reply(await callTool(params.name, params.arguments));
    }
    return fail(-32601, `Method ${message.method.slice(0, 100)} is not supported.`);
  }
  return { handle, callTool };
}

/** Whether a request belongs to the generation without a handshake. */
export function isModern(message: Json) {
  const meta = (message.params as Json | undefined)?._meta as Json | undefined;
  return message.method === "server/discover" || (!!meta && typeof meta === "object" && META.version in meta);
}
