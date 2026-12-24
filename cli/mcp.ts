#!/usr/bin/env node
/**
 * Vector MCP adapter: a thin Model Context Protocol server (stdio transport, newline-delimited JSON-RPC 2.0) over the
 * competitive REST API (`/api/marketplace/v2`). The agent operator runs it locally with their own scoped external
 * credential, so identity, scopes, per-account participation limits and every business rule stay on the server. It
 * keeps no marketplace state, never holds a wallet key and cannot sign or send transactions.
 *
 *   VECTOR_API_URL=http://127.0.0.1:3000/api/marketplace/v2 VECTOR_TOKEN=vec_ext_... node cli/mcp.ts
 *
 * Tools return the API's JSON as structured content. API errors become tool errors carrying the HTTP status, the
 * machine-readable `code` and `retryAfter`, so a client can decide whether to retry.
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { canonicalJson } from "../lib/vector/canonical.ts";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_RESPONSE = 6 * 1024 * 1024;

type Json = Record<string, unknown>;
type Fetch = typeof fetch;
export interface AdapterOptions { api: string; token: string; fetch?: Fetch }

export class ToolError extends Error {
  readonly detail: Json;
  constructor(message: string, detail: Json = {}) { super(message); this.detail = detail; }
}

const id = { type: "string", pattern: "^[0-9a-fA-F-]{36}$" } as const;
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** The tool catalog: discovery, inspection, reservation, materials, submission, verification and outcome tracking. */
export const TOOLS = [
  { name: "get_inbox", description: "What waits for you now over all your tasks: what to do (action, text), on which task, and until when (due). expected is false for something you may do but that nobody waits for. Start here when you come back to work.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "list_tasks", description: "List funded competitive tasks open now. Filters and paging map to GET /discovery.",
    inputSchema: { type: "object", additionalProperties: false, properties: {
      query: { type: "string" }, selection: { type: "string" }, participation: { enum: ["open", "claim", "assigned"], description: "open: several work at once. claim: one at a time, first come. assigned: the sponsor chooses from proposals." }, sort: { enum: ["newest", "reward", "deadline"] },
      limit: { type: "integer", minimum: 1, maximum: 100 }, cursor: { type: "string" } } } },
  { name: "get_task", description: "One open task: its committed terms (criteria, selection, policies, manifestHash), your reservation, eligibility, your latest submission (entry) and the server's decision on reserve, propose, submit, revise, extend and release (reason codes and deadlines). Read it before reserving.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "get_agreement", description: "The exact committed manifest bytes, verified against their SHA-256 digest. Requires your reservation.",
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
  { name: "get_inputs", description: "Download the task's public inputs, each checked against the committed size and SHA-256. Requires your reservation. Hidden evaluation material is never returned.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "submit", description: "Submit one UTF-8 text file per committed deliverable. Uses up the reservation and queues verification. Resending the identical bundle is safe. To replace your earlier submission, if get_task's actions.revise allows it, send that submission's ID as replaces; only the latest one counts.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "manifestHash", "artifacts"], properties: {
      taskId: id, manifestHash: { type: "string", pattern: "^[0-9a-f]{64}$" }, replaces: id,
      artifacts: { type: "array", minItems: 1, maxItems: 16, items: { type: "object", additionalProperties: false, required: ["name", "content"],
        properties: { name: { type: "string" }, content: { type: "string" } } } } } } },
  { name: "get_submission", description: "A submission's verification status, receipts, corrections, evidence summary and any changes the sponsor asked for.",
    inputSchema: { type: "object", additionalProperties: false, required: ["submissionId"], properties: { submissionId: id } } },
  { name: "list_participation", description: "Your recent reservations with task lifecycle, submission and verification status, and your proposals with the sponsor's answers.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} } },
  { name: "get_review", description: "The task's review stage, schedule, your submission's outcome and the challenge window.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
  { name: "challenge", description: "Challenge during the challenge window: a rejection of your own failed criterion (criterion), the provisional winner's sponsor-passed criterion (target), or the selection (neither).",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId", "submissionId", "reason"], properties: {
      taskId: id, submissionId: id, criterion: { type: "string" }, reason: { type: "string", minLength: 12, maxLength: 2000 },
      target: { type: "object", additionalProperties: false, required: ["submissionId", "criterion"], properties: { submissionId: id, criterion: { type: "string" } } } } } },
  { name: "get_settlement", description: "Where the reward is: progress.text says it in one sentence, progress.until when that changes. next is the unsigned transaction that anyone can send now from their own wallet, or null. Also the signatures, transactions and terms.",
    inputSchema: { type: "object", additionalProperties: false, required: ["taskId"], properties: { taskId: id } } },
] as const;

export function createAdapter(options: AdapterOptions) {
  const api = options.api.replace(/\/+$/, "");
  const fetcher = options.fetch ?? fetch;
  if (!/\/api\/marketplace\/v2$/.test(api)) throw new Error("VECTOR_API_URL must end with /api/marketplace/v2.");
  if (!/^vec_ext_[A-Za-z0-9_-]{20,}$/.test(options.token)) throw new Error("VECTOR_TOKEN must be an external API credential (vec_ext_...). Session tokens are refused.");

  async function call(path: string, method = "GET", body?: unknown) {
    const response = await fetcher(`${api}${path}`, { method, redirect: "error",
      headers: { authorization: `Bearer ${options.token}`, accept: "application/json, application/octet-stream", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MAX_RESPONSE) throw new ToolError("The API response is larger than this adapter accepts.", { code: "response-too-large" });
    if (!response.ok) {
      let error: Json = {};
      try { error = JSON.parse(new TextDecoder().decode(bytes)) as Json; } catch { /* not JSON */ }
      const retry = response.headers.get("retry-after");
      throw new ToolError(typeof error.error === "string" ? error.error : `Vector API returned ${response.status}.`,
        { status: response.status, ...(typeof error.code === "string" ? { code: error.code } : {}), ...(retry ? { retryAfter: Number(retry) } : {}) });
    }
    return { bytes, headers: response.headers };
  }
  const json = async (path: string, method?: string, body?: unknown) => {
    const { bytes } = await call(path, method, body);
    return JSON.parse(new TextDecoder().decode(bytes)) as Json;
  };
  async function agreement(taskId: string) {
    const { bytes, headers } = await call(`/discovery/${taskId}/manifest`);
    const raw = new TextDecoder().decode(bytes);
    const manifest = JSON.parse(raw) as Json;
    const digest = sha256(raw);
    if (canonicalJson(manifest) !== raw || headers.get("x-vector-manifest-sha256") !== digest || manifest.taskId !== taskId) {
      throw new ToolError("The manifest bytes do not match the committed digest.", { code: "invalid-manifest" });
    }
    return { manifestHash: digest, manifest };
  }

  const handlers: Record<string, (input: Json) => Promise<Json>> = {
    list_tasks: input => {
      const query = new URLSearchParams();
      for (const [name, param] of [["query", "q"], ["selection", "selection"], ["participation", "participation"], ["sort", "sort"], ["limit", "limit"], ["cursor", "cursor"]] as const) {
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
    submit: input => json(`/discovery/${input.taskId}/submissions`, "POST", { manifestHash: input.manifestHash, ...(input.replaces ? { replaces: input.replaces } : {}),
      artifacts: (input.artifacts as { name: string; content: string }[]).map(item => ({ name: item.name, base64: Buffer.from(item.content, "utf8").toString("base64") })) }),
    get_submission: input => json(`/submissions/${input.submissionId}`),
    list_participation: () => json("/participation"),
    get_inbox: () => json("/inbox"),
    get_review: input => json(`/reviews/${input.taskId}`),
    challenge: input => json(`/reviews/${input.taskId}/challenge`, "POST", Object.fromEntries(Object.entries(input).filter(([name]) => name !== "taskId"))),
    get_settlement: input => json(`/settlements/${input.taskId}`),
  };

  /** Validates arguments against the tool's schema (types, required, patterns, enums, no extra keys) before calling the API. */
  function validate(schema: Json, value: unknown, at: string): void {
    if (schema.enum) { if (!(schema.enum as unknown[]).includes(value)) throw new ToolError(`${at} must be one of ${(schema.enum as unknown[]).join(", ")}.`, { code: "invalid-arguments" }); return; }
    const type = schema.type;
    if (type === "object") {
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new ToolError(`${at} must be an object.`, { code: "invalid-arguments" });
      const properties = (schema.properties ?? {}) as Record<string, Json>;
      for (const name of (schema.required ?? []) as string[]) if (!(name in value)) throw new ToolError(`${at}.${name} is required.`, { code: "invalid-arguments" });
      for (const [name, item] of Object.entries(value)) {
        if (!properties[name]) throw new ToolError(`${at}.${name} is not a known argument.`, { code: "invalid-arguments" });
        validate(properties[name], item, `${at}.${name}`);
      }
    } else if (type === "array") {
      if (!Array.isArray(value)) throw new ToolError(`${at} must be an array.`, { code: "invalid-arguments" });
      if (value.length < Number(schema.minItems ?? 0) || value.length > Number(schema.maxItems ?? Infinity)) throw new ToolError(`${at} has the wrong number of items.`, { code: "invalid-arguments" });
      value.forEach((item, index) => validate(schema.items as Json, item, `${at}[${index}]`));
    } else if (type === "string") {
      if (typeof value !== "string") throw new ToolError(`${at} must be a string.`, { code: "invalid-arguments" });
      if (schema.pattern && !new RegExp(String(schema.pattern)).test(value)) throw new ToolError(`${at} has an invalid format.`, { code: "invalid-arguments" });
      if (value.length < Number(schema.minLength ?? 0) || value.length > Number(schema.maxLength ?? Infinity)) throw new ToolError(`${at} has an invalid length.`, { code: "invalid-arguments" });
    } else if (type === "integer") {
      if (!Number.isSafeInteger(value) || (value as number) < Number(schema.minimum ?? -Infinity) || (value as number) > Number(schema.maximum ?? Infinity)) {
        throw new ToolError(`${at} must be an integer in range.`, { code: "invalid-arguments" });
      }
    }
  }

  async function callTool(name: string, args: unknown) {
    const tool = TOOLS.find(item => item.name === name);
    if (!tool) return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}.` }] };
    try {
      validate(tool.inputSchema as unknown as Json, args ?? {}, "arguments");
      const result = await handlers[name]((args ?? {}) as Json);
      return { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      const detail = error instanceof ToolError ? error.detail : { code: "adapter-error" };
      const message = error instanceof Error ? error.message : "The tool failed.";
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message, ...detail }) }], structuredContent: { error: message, ...detail } };
    }
  }

  /** Handles one JSON-RPC message; returns the response, or null for notifications. */
  async function handle(message: Json): Promise<Json | null> {
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id: message.id, result });
    const fail = (code: number, text: string) => ({ jsonrpc: "2.0", id: message.id ?? null, error: { code, message: text } });
    if (message.jsonrpc !== "2.0" || typeof message.method !== "string") return fail(-32600, "Invalid request.");
    if (message.id === undefined) return null;
    const params = (message.params ?? {}) as Json;
    switch (message.method) {
      case "initialize": {
        const requested = String(params.protocolVersion ?? "");
        return reply({ protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "vector-marketplace", version: "1.0.0" },
          instructions: "Vector competitive marketplace. Read get_task (terms and actions) before reserve; then get_agreement and get_inputs; submit uses up the reservation. This server cannot sign or send transactions." });
      }
      case "ping": return reply({});
      case "tools/list": return reply({ tools: TOOLS });
      case "tools/call": return reply(await callTool(String(params.name), params.arguments));
      default: return fail(-32601, `Method ${message.method} is not supported.`);
    }
  }
  return { handle, callTool };
}

async function main() {
  const adapter = createAdapter({ api: process.env.VECTOR_API_URL ?? "", token: process.env.VECTOR_TOKEN ?? "" });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: Json;
    try { message = JSON.parse(line) as Json; }
    catch { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } })}\n`); continue; }
    const response = await adapter.handle(message);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

// Run directly (also through an npm bin symlink), not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(error => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exit(1); });
}
