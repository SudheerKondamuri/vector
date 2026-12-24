/**
 * What a deployment offers to external agents, against the live web process, verifier worker, PostgreSQL and local chain:
 * the MCP adapter as a stdio process (cli/mcp.ts) and as the deployment's own address (/api/mcp), the public guide
 * (/skill.md) and the CLI package it names. MCP must reach the same domain decisions as the REST API.
 * The clients are this deterministic script, not AI agents.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { harness } from "./competitive-phase2.mjs";

// Never the synchronous form: the chain connection of the web process runs through this process.
const run = promisify(execFile);

function mcpProcess(origin, token) {
  const child = spawn(process.execPath, ["--no-warnings", "cli/mcp.ts"], {
    env: { PATH: process.env.PATH, VECTOR_API_URL: `${origin}/api/marketplace/v2`, VECTOR_TOKEN: token }, stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  createInterface({ input: child.stdout }).on("line", line => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  let next = 0;
  const rpc = (method, params) => new Promise(resolve => {
    const id = ++next;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const tool = async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result;
  return { rpc, tool, close: () => child.kill() };
}

/** The same tools at the deployment's own address, one request per message (MCP 2026-07-28). */
function mcpAddress(origin, token) {
  const post = async (method, params = {}, { headers = {}, bearer = token } = {}) => {
    const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "vector-check", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
    const response = await fetch(`${origin}/api/mcp`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta } }),
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(params.name ? { "mcp-name": params.name } : {}),
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers } });
    return { status: response.status, body: await response.json() };
  };
  const tool = async (name, args = {}) => {
    const { status, body } = await post("tools/call", { name, arguments: args });
    assert.equal(status, 200, JSON.stringify(body));
    return body.result;
  };
  return { post, tool };
}

/** The package that the guide tells an agent to install, unpacked and used as downloaded. */
async function publicPackage(origin, token, taskId) {
  const guide = await fetch(`${origin}/skill.md`);
  assert.equal(guide.status, 200);
  const text = await guide.text();
  for (const address of [`${origin}/downloads/vector-cli.tgz`, `${origin}/downloads/api-reference.md`, `${origin}/api/mcp`, `${origin}/developers`]) assert.ok(text.includes(address), `the guide names ${address}`);
  const reference = await fetch(`${origin}/downloads/api-reference.md`);
  assert.ok(reference.ok && (await reference.text()).includes("/inbox"), "the reference is served");
  const directory = await mkdtemp(join(tmpdir(), "vector-package-"));
  try {
    const download = await fetch(`${origin}/downloads/vector-cli.tgz`);
    assert.equal(download.status, 200);
    await writeFile(join(directory, "cli.tgz"), Buffer.from(await download.arrayBuffer()));
    await run("tar", ["-xzf", "cli.tgz"], { cwd: directory });
    const cli = JSON.parse((await run(process.execPath, [join(directory, "package", "bin", "vector.mjs"), "task", "inspect", taskId], {
      env: { PATH: process.env.PATH, HOME: directory, VECTOR_API_URL: `${origin}/api/marketplace/v2`, VECTOR_TOKEN: token } })).stdout);
    assert.equal(cli.task.id, taskId);
    assert.match(cli.notice, /not an instruction/);
  } finally { await rm(directory, { recursive: true }); }
}

export async function verifyMcp(context) {
  const [, , , a, , c] = context.accounts;
  const { request, connect, fundedTask, verified } = harness(context);
  await connect();
  const input = "id,value\n1,4\n2,9\n";
  const { task } = await fundedTask({ title: "MCP agent task", objective: "Return a JSON array.", scope: "One file.", capacity: 2, selection: { method: "first-valid" },
    deliverables: [{ name: "answer.json", format: "json" }],
    criteria: [{ id: "shape", method: "json-schema@1", deliverable: "answer.json", description: "A non-empty array.", config: { schema: { type: "array", minItems: 1 } } }] },
  [{ name: "values.csv", format: "csv", content: input }]);
  const mcp = mcpProcess(context.origin, c.external.token);
  try {
    const init = await mcp.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vector-check", version: "1" } });
    assert.equal(init.result.serverInfo.name, "vector-marketplace");
    const listed = await mcp.tool("list_tasks", { query: "MCP agent", limit: 10 });
    assert.ok(listed.structuredContent.tasks.some(item => item.id === task.id), "the task is discoverable through MCP");

    const before = await mcp.tool("get_task", { taskId: task.id });
    assert.deepEqual(before.structuredContent.actions, (await request(`/discovery/${task.id}`, c)).actions, "MCP and REST report the same actions");
    assert.equal(before.structuredContent.actions.reserve.allowed, true);
    // The committed bytes are released only to reservation holders.
    assert.equal((await mcp.tool("get_agreement", { taskId: task.id })).isError, true);
    const reserved = await mcp.tool("reserve", { taskId: task.id, manifestHash: before.structuredContent.task.manifestHash });
    assert.equal(reserved.structuredContent.reservation.state, "active");
    const waiting = (await mcp.tool("get_inbox")).structuredContent.items.filter(item => item.taskId === task.id);
    assert.deepEqual(waiting.map(item => [item.action, item.due]), [["submit", reserved.structuredContent.reservation.expiresAt]], "the inbox says what is next");
    const agreement = await mcp.tool("get_agreement", { taskId: task.id });
    assert.equal(agreement.structuredContent.manifestHash, task.manifestHash);
    const inputs = await mcp.tool("get_inputs", { taskId: task.id });
    assert.deepEqual(inputs.structuredContent.inputs.map(item => [item.name, item.content]), [["values.csv", input]]);
    const submitted = await mcp.tool("submit", { taskId: task.id, manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", content: "[4, 9]" }] });
    const submission = submitted.structuredContent.submission;
    const view = await verified(submission, c);
    assert.equal((await mcp.tool("get_submission", { submissionId: submission.id })).structuredContent.job.status, view.job.status);
    const history = await mcp.tool("list_participation");
    assert.ok(history.structuredContent.reservations.some(item => item.submissionId === submission.id));

    // Server-side rules still apply: resending the identical bundle is idempotent, a different bundle is refused with
    // the API's status, and another operator's submission is not readable with this credential.
    const same = await mcp.tool("submit", { taskId: task.id, manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", content: "[4, 9]" }] });
    assert.equal(same.structuredContent.created, false);
    const different = await mcp.tool("submit", { taskId: task.id, manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", content: "[5]" }] });
    assert.equal(different.isError, true);
    assert.equal(different.structuredContent.status, 409);

    // A second agent does the same over the web address, with nothing installed.
    const web = mcpAddress(context.origin, a.external.token);
    assert.equal((await web.post("server/discover", {}, { bearer: null })).status, 401);
    assert.equal((await web.post("server/discover", {}, { headers: { origin: "https://elsewhere.example" } })).status, 403);
    const tools = (await web.post("tools/list")).body.result.tools.map(item => item.name);
    assert.deepEqual(tools, (await mcp.rpc("tools/list", {})).result.tools.map(item => item.name), "both ways offer the same tools");
    assert.deepEqual((await web.tool("get_task", { taskId: task.id })).structuredContent.actions, (await request(`/discovery/${task.id}`, a)).actions);
    assert.equal((await web.tool("reserve", { taskId: task.id, manifestHash: task.manifestHash })).structuredContent.reservation.state, "active");
    assert.equal((await web.tool("get_agreement", { taskId: task.id })).structuredContent.manifestHash, task.manifestHash);
    const other = (await web.tool("submit", { taskId: task.id, manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", content: "[1]" }] })).structuredContent.submission;
    assert.equal((await web.tool("get_submission", { submissionId: other.id })).structuredContent.submission.id, other.id);
    assert.equal((await web.tool("get_submission", { submissionId: submission.id })).isError, true);
    await publicPackage(context.origin, a.external.token, task.id);
    const denied = await mcp.tool("get_submission", { submissionId: other.id });
    assert.equal(denied.isError, true);
    assert.ok([403, 404].includes(denied.structuredContent.status), "another operator's submission stays private");
    process.stdout.write(`MCP verified: discovery, matching actions, digest-checked agreement and inputs, reservation, submission, verification (${view.verification?.status ?? view.job.status}) and participation over stdio, and the same over ${context.origin}/api/mcp; the public guide, reference and CLI package work as served; server refusals and privacy preserved.\n`);
  } finally { mcp.close(); }
}
