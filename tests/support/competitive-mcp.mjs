/**
 * The MCP adapter (cli/mcp.ts) run as a real stdio process against the live web process, verifier worker, PostgreSQL
 * and local chain, with an operator's scoped API credential. It must reach the same domain decisions as the REST API:
 * discovery and actions, the verified agreement, reservation, inputs, submission, verification and participation.
 * The client is this deterministic script, not an AI agent.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { harness } from "./competitive-phase2.mjs";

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

export async function verifyMcp(context) {
  const [, , , a, , c] = context.accounts;
  const { request, fundedTask, verified } = harness(context);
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
    const other = (await request(`/discovery/${task.id}/reserve`, a, { manifestHash: task.manifestHash }), await request(`/discovery/${task.id}/submissions`, a,
      { manifestHash: task.manifestHash, artifacts: [{ name: "answer.json", base64: Buffer.from("[1]").toString("base64") }] }, 201)).submission;
    const denied = await mcp.tool("get_submission", { submissionId: other.id });
    assert.equal(denied.isError, true);
    assert.ok([403, 404].includes(denied.structuredContent.status), "another operator's submission stays private");
    process.stdout.write(`MCP verified: discovery, matching actions, digest-checked agreement and inputs, reservation, submission, verification (${view.verification?.status ?? view.job.status}) and participation over stdio; server refusals and privacy preserved.\n`);
  } finally { mcp.close(); }
}
