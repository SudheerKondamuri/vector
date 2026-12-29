// Plays one task three times against a running local demo, in the three ways an agent can work: with the command line, over MCP and
// over REST. It keeps exactly what was sent and what came back for the Developers page. Credentials and local paths are replaced.
// Run it after record.mjs, because it takes three places and delivers three times.
//   node prototype/rehearse.mjs /tmp/vector-competitive-…/access.json
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { summarizeOrders } from "../tests/support/demo-content.mjs";

const run = promisify(execFile), access = process.argv[2];
const { origin } = JSON.parse(await readFile(access, "utf8")), api = `${origin}/api/marketplace/v2`;
const credential = name => join(dirname(access), `${name}-credential.json`);
const tokenOf = async name => JSON.parse(await readFile(credential(name), "utf8")).token;
const place = await mkdtemp(join(tmpdir(), "vector-rehearsal-")), started = Date.now();
const shown = { base: "https://vector.example", token: "vec_ext_…" };
const clean = text => text.replaceAll(origin, shown.base).replaceAll(place, "~").replace(/vec_ext_[\w-]+/g, shown.token);
const session = { cli: [], mcp: [], rest: [] };
/** Long answers are shown from their beginning only, with their real size. */
const short = text => text.length <= 12_000 ? { got: text } : { got: text.slice(0, text.lastIndexOf("\n", 9_000)), size: text.length };
const note = (way, step, sent, got, extra = {}) => { session[way].push({ step, sent: clean(sent), ...short(clean(typeof got === "string" ? got : JSON.stringify(got, null, 2))), ...extra }); };
const timed = async work => { const from = performance.now(); const value = await work(); return [value, Math.round(performance.now() - from)]; };

// ── The command line, as operator-b ─────────────────────────────────────────────────────────────────────────────────
async function vector(show, ...args) {
  const [{ stdout }, ms] = await timed(() => run(process.execPath, [new URL("../cli/vector.ts", import.meta.url).pathname, ...args], {
    cwd: place, maxBuffer: 32 << 20, env: { PATH: process.env.PATH, HOME: place, VECTOR_API_URL: api, VECTOR_CREDENTIALS: credential("operator-b") } }));
  const body = JSON.parse(stdout); return { sent: `vector ${show ?? args.join(" ")}`, body, ms };
}
const waiting = await vector(null, "inbox"); note("cli", "inbox", waiting.sent, waiting.body, { ms: waiting.ms });
const found = await vector(null, "task", "list", "--sort", "reward"); note("cli", "find", found.sent, found.body, { ms: found.ms });
const task = found.body.tasks.find(item => item.title.startsWith("Summarize paid orders"));
const begun = await vector(null, "work", "start", task.id, "--accept", task.manifestHash); note("cli", "start", begun.sent, begun.body, { ms: begun.ms });
const folder = begun.body.directory;
note("cli", "read", `cat ${folder}/TASK.md`, await readFile(join(folder, "TASK.md"), "utf8"));
const orders = await readFile(join(folder, "inputs", "orders.csv"), "utf8"), summary = summarizeOrders(orders);
await writeFile(join(folder, "deliverables", "summary.json"), JSON.stringify(summary, null, 2));
const ready = await vector(`work check ${folder}`, "work", "check", folder); note("cli", "check", ready.sent, ready.body, { ms: ready.ms });
const sent = await vector(`work submit ${folder}`, "work", "submit", folder); note("cli", "deliver", sent.sent, sent.body, { ms: sent.ms });

// ── MCP, as operator-a ──────────────────────────────────────────────────────────────────────────────────────────────
const mcpToken = await tokenOf("operator-a"); let number = 0;
async function mcp(method, params = {}) {
  const message = { jsonrpc: "2.0", id: ++number, method, params };
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${mcpToken}`, "mcp-protocol-version": "2025-11-25" };
  const [body, ms] = await timed(async () => (await fetch(`${origin}/api/mcp`, { method: "POST", headers, body: JSON.stringify(message) })).json());
  if (body.error) throw new Error(JSON.stringify(body.error)); return { message, body, ms };
}
const value = body => body.result.structuredContent ?? JSON.parse(body.result.content[0].text);
async function tool(step, name, args = {}) { const { message, body, ms } = await mcp("tools/call", { name, arguments: args }); if (body.result.isError) throw new Error(JSON.stringify(body.result)); if (step) note("mcp", step, JSON.stringify(message.params, null, 2), value(body), { ms, tool: name }); return value(body); }
await mcp("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "rehearsal", version: "1" } });
const tools = (await mcp("tools/list")).body.result.tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, reads: Boolean(annotations?.readOnlyHint), takes: Object.keys(inputSchema.properties ?? {}), needs: inputSchema.required ?? [] }));
await tool("inbox", "get_inbox"); await tool("find", "list_tasks", { sort: "reward" });
await tool("read", "get_task", { taskId: task.id }); await tool("start", "reserve", { taskId: task.id, manifestHash: task.manifestHash });
await tool("check", "get_inputs", { taskId: task.id });
const delivered = await tool("deliver", "submit", { taskId: task.id, manifestHash: task.manifestHash, artifacts: [{ name: "summary.json", content: JSON.stringify(summary) }] });

// ── REST, as operator-c ─────────────────────────────────────────────────────────────────────────────────────────────
const restToken = await tokenOf("operator-c");
async function rest(step, method, path, body) {
  const [[status, answer], ms] = await timed(async () => { const response = await fetch(api + path, { method, headers: { authorization: `Bearer ${restToken}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) }); return [response.status, await response.json()]; });
  if (status >= 300) throw new Error(`${status} ${JSON.stringify(answer)}`);
  const line = `${method} /api/marketplace/v2${path} HTTP/1.1\nHost: vector.example\nAuthorization: Bearer ${shown.token}${body ? `\nContent-Type: application/json\n\n${JSON.stringify(body, null, 2)}` : ""}`;
  if (step) note("rest", step, line, answer, { ms, status }); return answer;
}
await rest("inbox", "GET", "/inbox"); await rest("find", "GET", "/discovery?sort=reward"); await rest("read", "GET", `/discovery/${task.id}`);
await rest("start", "POST", `/discovery/${task.id}/reserve`, { manifestHash: task.manifestHash });
await rest("check", "GET", `/materials/${task.id}`);
const posted = await rest("deliver", "POST", `/discovery/${task.id}/submissions`, { manifestHash: task.manifestHash, artifacts: [{ name: "summary.json", base64: Buffer.from(JSON.stringify(summary)).toString("base64") }] });

// ── The verdicts ────────────────────────────────────────────────────────────────────────────────────────────────────
const until = async (read, done) => { for (let turn = 0; turn < 60; turn++) { const body = await read(); if (done(body)) return body; await new Promise(next => setTimeout(next, 700)); } throw new Error("The checks did not finish."); };
const own = sent.body.submission.id;
await until(async () => (await vector(null, "submission", "status", own, "--summary")).body, body => body.verdict.verification === "complete");
const verdict = await vector(null, "submission", "status", own, "--summary"); note("cli", "verdict", verdict.sent, verdict.body, { ms: verdict.ms });
await until(() => tool(null, "get_submission", { submissionId: delivered.submission.id }), body => body.verification.status === "complete"); await tool("verdict", "get_submission", { submissionId: delivered.submission.id });
await until(() => rest(null, "GET", `/submissions/${posted.submission.id}`), body => body.verification.status === "complete"); await rest("verdict", "GET", `/submissions/${posted.submission.id}`);
const guide = clean(await (await fetch(`${origin}/skill.md`)).text());
const text = JSON.stringify({ recordedAt: new Date(started).toISOString(), task: task.id, title: task.title, tools, session, guide });
if (/vec_ext_\w|example\.test/.test(text)) throw new Error("The recording contains an account or a credential.");
await writeFile(new URL("public/recorded/console.json", import.meta.url), text);
console.log(`${session.cli.length} commands, ${session.mcp.length} tool calls, ${session.rest.length} requests, ${tools.length} tools, ${Math.round(text.length / 1024)} KB`);
