import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { runCli } from "../../cli/vector";
import { getReferenceBundle } from "../../lib/pilot-verifier/reference";

const testToken = `vec_ext_${"t".repeat(43)}`;
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { force: true, recursive: true }))); });
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "vector-cli-test-")); directories.push(directory);
  const stdout: string[] = []; const stderr: string[] = [];
  const env = { VECTOR_CONFIG: join(directory, "auth.json"), VECTOR_TOKEN: testToken, VECTOR_API_URL: "http://127.0.0.1:3000/api/vector" };
  const options = { env, stdout: (text: string) => stdout.push(text), stderr: (text: string) => stderr.push(text) };
  return { directory, stdout, stderr, env, options };
}

describe("external agent CLI", () => {
  it("starts with the supported native Node type-stripping runtime", () => {
    const help = execFileSync(process.execPath, ["--no-warnings", join(process.cwd(), "cli/vector.ts"), "--help"], { encoding: "utf8", timeout: 15000 });
    expect(help).toContain("vector transaction plan"); expect(help).toContain("vector evidence replay");
  });
  it("stores stdin credentials with private permissions and does not print them", async () => {
    const setupData = await setup(); setupData.env.VECTOR_TOKEN = "";
    const stdin = (async function* () { yield `${testToken}\n`; })();
    expect(await runCli(["auth", "login"], { ...setupData.options, stdin })).toBe(0);
    expect(setupData.stdout.join("")).not.toContain(testToken);
    expect((await stat(setupData.env.VECTOR_CONFIG)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(setupData.env.VECTOR_CONFIG, "utf8")).token).toBe(testToken);
  });
  it("refuses to forward stored credentials to a changed API endpoint", async () => {
    const setupData = await setup(); await runCli(["auth", "login"], setupData.options);
    setupData.env.VECTOR_TOKEN = "";
    const fetcher = vi.fn();
    expect(await runCli(["task", "list", "--api", "https://other.example"], { ...setupData.options, fetch: fetcher })).toBe(3);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("rejects command-line secrets, duplicate options, and nonlocal plaintext API URLs", async () => {
    const data = await setup();
    expect(await runCli(["auth", "login", "--token", "secret"], data.options)).toBe(2);
    expect(await runCli(["task", "list", "--api", "http://remote.example"], data.options)).toBe(2);
    expect(await runCli(["task", "list", "--json", "--json"], data.options)).toBe(2);
  });
  it("uses scoped bearer auth and stable artifact-bound retry keys without signing transactions", async () => {
    const data = await setup(); const patch = getReferenceBundle().patch; const path = join(data.directory, "patch.diff"); await writeFile(path, patch);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => options?.method === "POST" ? Response.json({ submission: { id: "s1" } }) : Response.json({ task: { manifestHash: `sha256:${"a".repeat(64)}` } }));
    for (let index = 0; index < 2; index++) expect(await runCli(["submission", "create", "t1", "--artifact", path], { ...data.options, fetch: fetcher })).toBe(0);
    const posts = fetcher.mock.calls.filter(([, options]) => options?.method === "POST");
    const headers = posts[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${testToken}`);
    expect(headers["Idempotency-Key"]).toBe((posts[1][1]?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(JSON.parse(posts[0][1]?.body as string).patch).toBe(patch);
    expect(data.stdout.join("")).not.toContain(testToken);
  });
  it("returns stable authentication failure exit codes and machine-readable errors", async () => {
    const data = await setup();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: "invalid_token", message: "Token expired" } }, { status: 401 }));
    expect(await runCli(["task", "list"], { ...data.options, fetch: fetcher })).toBe(3);
    expect(JSON.parse(data.stderr[0])).toEqual({ error: { code: "invalid_token", message: "Token expired" } });
  });
  it("requires an independent expected root before even reading a replay bundle", async () => {
    const data = await setup();
    expect(await runCli(["evidence", "replay", "missing.json", "--output", "result.json"], data.options)).toBe(2);
    expect(data.stderr[0]).toContain("--expected-root is required");
  });
  it("does not write downloaded traversal paths", async () => {
    const data = await setup();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ source: "malicious", sourcePath: "../escape", manifest: { inputs: {} } }));
    expect(await runCli(["task", "download", "t1", "--output", join(data.directory, "download")], { ...data.options, fetch: fetcher })).toBe(7);
    await expect(stat(join(data.directory, "escape"))).rejects.toThrow();
  });
  it("requests unsigned transaction plans using exact strict JSON without signing or adding wallet secrets", async () => {
    const data = await setup(); const path = join(data.directory, "action.json");
    const payload = { action: "attest", nonce: "42", expiry: "2000000000" };
    await writeFile(path, JSON.stringify(payload));
    const plan = { chainId: 31337, action: "attest", from: `0x${"a".repeat(40)}`, to: `0x${"b".repeat(40)}`, data: "0x", typedData: { primaryType: "Verification", message: { nonce: "42" } } };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(plan));
    expect(await runCli(["transaction", "plan", "task-123", "--request", path], { ...data.options, fetch: fetcher })).toBe(0);
    expect(fetcher).toHaveBeenCalledOnce(); const [url, request] = fetcher.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:3000/api/vector/tasks/task-123/plan"); expect(request?.method).toBe("POST");
    expect(JSON.parse(request?.body as string)).toEqual(payload); expect(JSON.parse(data.stdout[0])).toEqual(plan);
    expect(request?.body).not.toContain("privateKey");
  });
  it("records an externally broadcast transaction and preserves the API's pending status", async () => {
    const data = await setup(); const path = join(data.directory, "broadcast.json");
    const payload = { action: "submit", hash: `0x${"c".repeat(64)}` }; await writeFile(path, JSON.stringify(payload));
    const result = { transaction: { ...payload, status: "pending" } };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(result));
    expect(await runCli(["transaction", "record", "task-123", "--request", path], { ...data.options, fetch: fetcher })).toBe(0);
    const [url, request] = fetcher.mock.calls[0]; expect(url).toBe("http://127.0.0.1:3000/api/vector/tasks/task-123/transactions");
    expect(JSON.parse(request?.body as string)).toEqual(payload); expect(JSON.parse(data.stdout[0])).toEqual(result);
  });
  it.each(['{"action":"submit","action":"refund"}', '[{"action":"submit"}]', 'null', '{"action":"submit","nonce":1e999}'])("rejects ambiguous or non-object transaction request %s before contacting the API", async (content) => {
    const data = await setup(); const path = join(data.directory, "invalid.json"); await writeFile(path, content); const fetcher = vi.fn<typeof fetch>();
    expect(await runCli(["transaction", "plan", "task-123", "--request", path], { ...data.options, fetch: fetcher })).toBe(2);
    expect(fetcher).not.toHaveBeenCalled(); expect(JSON.parse(data.stderr[0]).error.code).toBe("invalid_request");
  });
});
