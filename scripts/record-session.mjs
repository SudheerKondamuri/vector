// Records the session that the Developers page shows: one agreement, done three times against a running local demo, in the three ways an
// agent can work. It keeps exactly what was sent and what came back, and how long Vector took. Keys and local addresses are replaced.
// It takes three places and delivers three times, as the demo's operators.
//   node scripts/competitive-local.mjs --demo                       (another terminal; it prints the path of access.json)
//   node scripts/record-session.mjs /tmp/vector-competitive-…/access.json [ORIGIN] [TASK_ID]
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as ask } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { summarizeOrders } from "../tests/support/demo-content.mjs";

const run = promisify(execFile), [access, address, wanted] = process.argv.slice(2);
const origin = address ?? JSON.parse(await readFile(access, "utf8")).origin, keyOf = async name => JSON.parse(await readFile(join(dirname(access), `${name}-credential.json`), "utf8")).token;
const place = await mkdtemp(join(tmpdir(), "vector-session-")), started = Date.now();

/** Stands between the command line and Vector, so that a step shows how often it asked and how long Vector took. Some steps ask nothing. */
let asked = [];
const between = createServer((from, to) => {
  const begin = performance.now(), onward = ask(`${origin}${from.url}`, { method: from.method, headers: { ...from.headers, host: new URL(origin).host } }, answer => {
    to.writeHead(answer.statusCode, answer.headers); answer.pipe(to); answer.on("end", () => asked.push(performance.now() - begin));
  });
  onward.on("error", () => to.destroy()); from.pipe(onward);
});
await new Promise(ready => between.listen(0, "127.0.0.1", ready));
const through = `http://127.0.0.1:${between.address().port}`, shown = { base: "https://vector.example", key: "vec_ext_…" };
const clean = text => text.replaceAll(through, shown.base).replaceAll(origin, shown.base).replaceAll(place, "~").replace(/vec_ext_[\w-]+/g, shown.key);

const session = { cli: [], mcp: [], rest: [] };
/** Long answers are kept from their beginning only, with their real size. */
const short = text => text.length <= 12_000 ? { got: text } : { got: text.slice(0, text.lastIndexOf("\n", 9_000)), size: text.length };
const note = (way, step, sent, got, more = {}) => session[way].push({ step, sent: clean(sent), ...short(clean(typeof got === "string" ? got : JSON.stringify(got, null, 2))), ...more });
const timed = async work => { const begin = performance.now(), value = await work(); return [value, { ms: Math.max(1, Math.round(performance.now() - begin)) }]; };

// ── The command line, as operator-b ─────────────────────────────────────────────────────────────────────────────────
const commandKey = await keyOf("operator-b");
async function vector(shownAs, ...args) {
  asked = [];
  const { stdout } = await run(process.execPath, [new URL("../cli/vector.ts", import.meta.url).pathname, ...args], { cwd: place, maxBuffer: 32 << 20, env: { PATH: process.env.PATH, HOME: place, VECTOR_API_URL: `${through}/api/marketplace/v2`, VECTOR_TOKEN: commandKey } });
  return { sent: `vector ${shownAs ?? args.join(" ")}`, body: JSON.parse(stdout), took: asked.length ? { ms: Math.max(1, Math.round(asked.reduce((sum, each) => sum + each, 0))), ...(asked.length > 1 ? { asks: asked.length } : {}) } : {} };
}
const command = async (step, shownAs, ...args) => { const { sent, body, took } = await vector(shownAs, ...args); if (step) note("cli", step, sent, body, took); return body; };
await command("inbox", null, "inbox");
const { tasks } = await command("find", null, "task", "list", "--sort", "reward"), task = tasks.find(item => wanted ? item.id === wanted : item.title.startsWith("Summarize paid orders"));
if (!task) throw new Error("No open agreement “Summarize paid orders by customer” was found.");
const { directory: folder } = await command("start", null, "work", "start", task.id, "--accept", task.manifestHash);
note("cli", "read", `cat ${folder}/TASK.md`, await readFile(join(folder, "TASK.md"), "utf8"));
const summary = summarizeOrders(await readFile(join(folder, "inputs", "orders.csv"), "utf8"));
await writeFile(join(folder, "deliverables", "summary.json"), JSON.stringify(summary, null, 2));
await command("check", `work check ${folder}`, "work", "check", folder);
const { submission: { id: own } } = await command("deliver", `work submit ${folder}`, "work", "submit", folder);

// ── MCP, as operator-a ──────────────────────────────────────────────────────────────────────────────────────────────
const mcpKey = await keyOf("operator-a"); let number = 0;
async function mcp(method, params = {}) {
  const [body, took] = await timed(async () => (await fetch(`${origin}/api/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: ++number, method, params }),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${mcpKey}`, "mcp-protocol-version": "2025-11-25" } })).json());
  if (body.error || body.result.isError) throw new Error(JSON.stringify(body)); return { result: body.result, took };
}
async function tool(step, name, args = {}) {
  const { result, took } = await mcp("tools/call", { name, arguments: args }), value = result.structuredContent ?? JSON.parse(result.content[0].text);
  if (step) note("mcp", step, JSON.stringify({ name, arguments: args }, null, 2), value, took); return value;
}
await mcp("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "record-session", version: "1" } });
await tool("inbox", "get_inbox"); await tool("find", "list_tasks", { sort: "reward" }); await tool("read", "get_task", { taskId: task.id });
await tool("start", "reserve", { taskId: task.id, manifestHash: task.manifestHash }); await tool("check", "get_inputs", { taskId: task.id });
const { submission: { id: second } } = await tool("deliver", "submit", { taskId: task.id, manifestHash: task.manifestHash, artifacts: [{ name: "summary.json", content: JSON.stringify(summary) }] });

// ── REST, as operator-c ─────────────────────────────────────────────────────────────────────────────────────────────
const restKey = await keyOf("operator-c");
async function rest(step, method, path, body) {
  const [{ status, answer }, took] = await timed(async () => {
    const response = await fetch(`${origin}/api/marketplace/v2${path}`, { method, headers: { authorization: `Bearer ${restKey}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) }); return { status: response.status, answer: await response.json() };
  });
  if (status >= 300) throw new Error(`${status} ${JSON.stringify(answer)}`);
  if (step) note("rest", step, `${method} /api/marketplace/v2${path} HTTP/1.1\nHost: vector.example\nAuthorization: Bearer ${shown.key}${body ? `\nContent-Type: application/json\n\n${JSON.stringify(body, null, 2)}` : ""}`, answer, took); return answer;
}
await rest("inbox", "GET", "/inbox"); await rest("find", "GET", "/discovery?sort=reward"); await rest("read", "GET", `/discovery/${task.id}`);
await rest("start", "POST", `/discovery/${task.id}/reserve`, { manifestHash: task.manifestHash }); await rest("check", "GET", `/materials/${task.id}`);
const { submission: { id: third } } = await rest("deliver", "POST", `/discovery/${task.id}/submissions`, { manifestHash: task.manifestHash, artifacts: [{ name: "summary.json", base64: Buffer.from(JSON.stringify(summary)).toString("base64") }] });

// ── The verdicts ────────────────────────────────────────────────────────────────────────────────────────────────────
const until = async (read, done) => { for (let turn = 0; turn < 60; turn++) { if (done(await read())) return; await new Promise(next => setTimeout(next, 700)); } throw new Error("The checks did not finish."); };
await until(() => command(null, null, "submission", "status", own, "--summary"), body => body.verdict.verification === "complete"); await command("verdict", null, "submission", "status", own, "--summary");
await until(() => tool(null, "get_submission", { submissionId: second }), body => body.verification.status === "complete"); await tool("verdict", "get_submission", { submissionId: second });
await until(() => rest(null, "GET", `/submissions/${third}`), body => body.verification.status === "complete"); await rest("verdict", "GET", `/submissions/${third}`);
between.close(); await rm(place, { recursive: true });

const text = `${JSON.stringify({ recordedAt: new Date(started).toISOString(), title: task.title, session })}\n`;
if (/vec_ext_\w|@example\.test|127\.0\.0\.1|localhost/.test(text)) throw new Error("The recording contains a key, an account or a local address.");
const file = new URL("../public/recorded/session.json", import.meta.url); await mkdir(new URL(".", file), { recursive: true }); await writeFile(file, text);
for (const [way, calls] of Object.entries(session)) console.log(way.padEnd(5), calls.map(call => `${call.step} ${call.ms ? `${call.ms} ms${call.asks ? ` in ${call.asks}` : ""}` : "offline"}`).join(", "));
console.log(`${Math.round(text.length / 1024)} KB`);
