/** Repository archives, the GitHub importer and who may read a task's materials. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type pg from "pg";
import { keccak256, toHex } from "viem";
import { archiveSize, comparePaths, entryHeader, orderedTree, pathProblem, treeChecker, writeArchive, TRAILER, type FileMode } from "../../lib/work/tar";
import { readSnapshot, treeDigest } from "../../lib/work/snapshot";
import { githubRepository } from "../../lib/work/github";
import { sweepStorage } from "../../lib/storage/uploads";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { sha256 } from "../../lib/platform/canonical";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, person, seedPeople, testDatabaseUrl, type Person } from "../support/pg-fixture";
import { mirrorEscrow, StubChain, stubProfileV4 } from "../support/stub-chain";

type Files = Record<string, string | Buffer>;
async function pack(files: Files, executable: string[] = []) {
  const tree = orderedTree(Object.entries(files).map(([path, content]) => ({ path, mode: (executable.includes(path) ? "755" : "644") as FileMode, sizeBytes: Buffer.byteLength(content), content: Buffer.from(content) })));
  const chunks: Uint8Array[] = [];
  for await (const chunk of writeArchive(tree, async function* (file) { if (file.content.length) yield file.content; })) chunks.push(chunk);
  const archive = Buffer.concat(chunks);
  expect(archive.length).toBe(archiveSize(tree));
  return archive;
}
async function* pieces(archive: Buffer, size = 700) { for (let at = 0; at < archive.length; at += size) yield archive.subarray(at, at + size); }
const project: Files = { "package.json": "{\"name\":\"demo\"}\n", "src/index.ts": "export * from \"./money\";\n", "src/money.ts": "export const cents = 1;\n", "src-old/a.txt": "a", "test/money.test.ts": "",
  "bin/run.sh": "#!/bin/sh\n", "docs/日本語 notes.md": "# Notes\n", [`deep/${"directory-name/".repeat(14)}file.txt`]: "deep", [`x${"y".repeat(180)}.bin`]: randomBytes(1500) };

describe("canonical archive", () => {
  it("round-trips a tree, is deterministic, and is readable by ordinary tar", async () => {
    const archive = await pack(project, ["bin/run.sh"]);
    expect((await pack(Object.fromEntries(Object.entries(project).reverse()), ["bin/run.sh"])).equals(archive)).toBe(true);
    const index = await readSnapshot(pieces(archive));
    expect(index.files.map(file => file.path)).toEqual(Object.keys(project).sort(comparePaths));
    for (const file of index.files) {
      expect(archive.subarray(file.offset, file.offset + file.sizeBytes).equals(Buffer.from(project[file.path]))).toBe(true);
      expect(file.sha256).toBe(sha256(Buffer.from(project[file.path])));
      expect(file.mode).toBe(file.path === "bin/run.sh" ? "755" : "644");
    }
    expect(index.treeDigest).toBe(treeDigest(index.files));
    const directory = await mkdtemp(join(tmpdir(), "vector-tar-"));
    try {
      await writeFile(join(directory, "a.tar"), archive);
      await mkdir(join(directory, "out"));
      execFileSync("tar", ["-xf", join(directory, "a.tar"), "-C", join(directory, "out")]);
      for (const [path, content] of Object.entries(project)) expect((await readFile(join(directory, "out", path))).equals(Buffer.from(content))).toBe(true);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("orders paths by bytes, not by JavaScript string order", () => {
    expect(comparePaths("\u{1F600}", "\uFF5E")).toBeGreaterThan(0);
    expect(["a/b", "a-b", "a"].sort(comparePaths)).toEqual(["a", "a-b", "a/b"]);
  });

  it("refuses unsafe paths and trees that cannot exist on disk", () => {
    for (const path of ["", "/etc/passwd", "../x", "a/../b", "a//b", "./a", "a/", "a\\b", "C:/x", "a\nb", ".git/config", "sub/.GIT/hooks/x", ".git./x", "git~1/x", ".git::$INDEX_ALLOCATION/hooks/x", "a:b", ".g\u200cit/hooks/x", "a\u2028b", "a".repeat(256), "\ud800", `${"d/".repeat(220)}f`]) expect(pathProblem(path), path).not.toBeNull();
    for (const path of ["a", ".github/workflows/ci.yml", ".gitignore", "git/x", "a b/ü.txt"]) expect(pathProblem(path)).toBeNull();
    const tree = (...paths: string[]) => () => orderedTree(paths.map(path => ({ path, mode: "644" as const, sizeBytes: 0 })));
    expect(tree("a", "a/b")).toThrow("both a file and a directory");
    expect(tree("a", "a-b", "a/b")).toThrow("both a file and a directory");
    expect(tree("a", "a")).toThrow("repeated");
    expect(tree()).toThrow("no files");
    const check = treeChecker();
    check("b");
    expect(() => check("a")).toThrow("out of order");
  });

  it("refuses every archive that is not the canonical encoding of its files", async () => {
    const good = await pack({ "a.txt": "hello", "b.txt": "x" });
    const refused = (bytes: Buffer) => expect(readSnapshot(pieces(bytes))).rejects.toThrow();
    const altered = (at: number, value: number) => { const copy = Buffer.from(good); copy[at] = value; return copy; };
    await refused(altered(156, "2".charCodeAt(0)));      // a symbolic link
    await refused(altered(100 + 3, "4".charCodeAt(0)));  // set-uid bit
    await refused(altered(136, "1".charCodeAt(0)));      // a modification time
    await refused(altered(512 + 5, 1));                  // data hidden in padding
    await refused(good.subarray(0, 700));                // truncated
    await refused(Buffer.concat([good, Buffer.from("tail")]));
    await refused(Buffer.concat([good.subarray(0, good.length - 1024), good]));
    await refused(Buffer.from(TRAILER));
    await refused(randomBytes(4096));
    // An entry whose header is self-consistent but whose path escapes.
    const escaping = Buffer.concat([entryHeader({ path: "../evil", mode: "644", sizeBytes: 0 }), TRAILER]);
    await expect(readSnapshot(pieces(escaping))).rejects.toThrow("simplest form");
    // Ordinary tar output is not canonical: it has owners, times and directories.
    const directory = await mkdtemp(join(tmpdir(), "vector-tar-"));
    try {
      await writeFile(join(directory, "a.txt"), "hello");
      await refused(execFileSync("tar", ["-cf", "-", "-C", directory, "a.txt"]));
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("stops if a file changes size while it is packed", async () => {
    const run = async () => { for await (const _ of writeArchive([{ path: "a", mode: "644" as const, sizeBytes: 5 }], async function* () { yield Buffer.from("abc"); })) { /* drain */ } };
    await expect(run()).rejects.toThrow("changed while");
  });
});

describe("GitHub addresses", () => {
  it("accepts only github.com repositories", () => {
    expect(githubRepository("octo/hello.git").url).toBe("https://github.com/octo/hello");
    expect(githubRepository("https://github.com/octo/hello/").name).toBe("hello");
    for (const value of ["http://github.com/a/b", "https://evil.test/a/b", "https://github.com.evil.test/a/b", "a/..", "a/b/c", "a", 5, "https://u:p@github.com/a/b", "a/b?x"]) expect(() => githubRepository(value)).toThrow("GitHub repository");
  });
});

describe.skipIf(!testDatabaseUrl)("materials on PostgreSQL", { timeout: 30_000 }, () => {
  let pool: pg.Pool;
  let database: string;
  let root: string;
  const chain = new StubChain();
  const [sponsor, other, visitor, entrant] = ["sponsor", "other", "visitor", "entrant"].map(name => person(`wc-${name}`));
  const [primary, backup] = [person("wc-primary", true), person("wc-backup", true)];

  const send = (who: Person, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const raw = Buffer.isBuffer(body);
    return handleCompetitiveRequest(new Request(`http://localhost/api/marketplace/v2/${path}`, { method, headers: { cookie: `vector_pilot_session=${who.session}`, origin: "http://localhost", host: "localhost",
      ...(body === undefined ? {} : { "content-type": raw ? "application/octet-stream" : "application/json" }), ...headers }, body: body === undefined ? undefined : raw ? new Uint8Array(body) : JSON.stringify(body) }));
  };
  const call = async (...args: Parameters<typeof send>) => { const response = await send(...args); return { status: response.status, body: await response.json() }; };
  const upload = async (who: Person, content: Buffer) => {
    const { body } = await call(who, "POST", "uploads", { sizeBytes: content.length, sha256: sha256(content) });
    await call(who, "PATCH", `uploads/${body.id}`, content, { "upload-offset": "0" });
    expect((await call(who, "POST", `uploads/${body.id}/complete`, {})).body.state).toBe("complete");
    return body.id as string;
  };
  const snapshot = async (who: Person, files: Files, source: unknown = { kind: "git", commit: "a".repeat(40) }) => call(who, "POST", "snapshots", { uploadId: await upload(who, await pack(files)), source });
  const agreement = (work?: unknown) => ({ title: "Fix rounding", objective: "Round half up.", scope: "src only.", capacity: 3, submissionDeadline: "2030-01-01T00:00:00.000Z", reviewHours: 1, challengeHours: 1,
    primaryReviewerId: primary.id, backupReviewerId: backup.id, rewardAtomic: "1000000", deliverables: [{ name: "report.md", format: "markdown" }],
    criteria: [{ id: "review", description: "Reads well.", deliverable: "report.md", method: "sponsor-review@1" }], selection: { method: "sponsor-choice", rules: "Best." }, ...(work ? { work } : {}) });
  /** A task with a repository, a data file and a small input, committed through the API and funded on the stub chain. */
  const fundedTask = async (work: unknown) => {
    const { body: { snapshot: made } } = await snapshot(sponsor, project);
    let { task } = (await call(sponsor, "POST", "tasks", agreement(work))).body;
    const attach = async (body: unknown) => { const result = await call(sponsor, "POST", `tasks/${task.id}/materials`, body, { "if-match": `"${task.revision}"` }); expect(result.status, JSON.stringify(result.body)).toBe(201); task = result.body.task; };
    await attach({ kind: "repository", name: "ledger", snapshotId: made.id });
    await attach({ kind: "file", name: "prices.bin", uploadId: await upload(sponsor, data) });
    task = (await call(sponsor, "POST", `tasks/${task.id}/inputs`, Buffer.from("a,b\n1,2\n"), { "if-match": `"${task.revision}"`, "x-vector-input-name": "sample.csv", "x-vector-input-format": "csv" })).body.task;
    const committed = await call(sponsor, "POST", `tasks/${task.id}/commit`, {}, { "if-match": `"${task.revision}"` });
    expect(committed.status, JSON.stringify(committed.body)).toBe(200);
    const wallet = (seed: string) => `0x${sha256(seed).slice(0, 40)}`;
    await pool.query("INSERT INTO vector_competitive_funding (task_id, sponsor, primary_wallet, backup_wallet, escrow_key) VALUES ($1,$2,$3,$4,$5)",
      [task.id, wallet("s"), wallet("p"), wallet("b"), keccak256(toHex(task.id as string))]);
    await mirrorEscrow(chain, pool, { id: task.id, draft: task.draft }, 1, 2);
    return committed.body.task as { id: string; revision: number; manifestHash: string; materials: { id: string; kind: string; name: string }[]; inputs: { id: string }[] };
  };
  const data = randomBytes(3000);

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "work"));
    root = await mkdtemp(join(tmpdir(), "vector-work-"));
    chain.useGeneration4();
    for (const [name, value] of Object.entries({ DATABASE_URL: database, VECTOR_STORAGE: "postgres", VECTOR_OBJECT_STORE_DIR: root, VECTOR_COMPETITIVE_RATE_LIMITS: '{"write":10000,"read":10000}',
      VECTOR_COMPETITIVE_RPC_URL: await chain.start(), VECTOR_COMPETITIVE_SETTLEMENT_PROFILE: JSON.stringify({ id: stubProfileV4.id, version: stubProfileV4.version, chainId: 31337, contractAddress: stubProfileV4.contractAddress, tokenAddress: stubProfileV4.tokenAddress }) })) vi.stubEnv(name, value);
    await seedPeople([sponsor, other, visitor, entrant, primary, backup]);
    await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2)", [entrant.id, `0x${"ab".repeat(20)}`]);
  }, 30_000);
  afterEach(() => { vi.unstubAllGlobals(); });
  afterAll(async () => { await chain.stop(); vi.unstubAllEnvs(); if (database) await poolFor(database).end(); if (root) await rm(root, { recursive: true, force: true }); });

  it("indexes an uploaded snapshot and refuses invalid archives, sources and other people's uploads", async () => {
    const made = await snapshot(sponsor, project);
    expect(made.status).toBe(201);
    expect(made.body.snapshot).toMatchObject({ fileCount: Object.keys(project).length, source: { kind: "git", commit: "a".repeat(40) } });
    expect((await call(sponsor, "POST", "snapshots", { uploadId: await upload(sponsor, randomBytes(2048)) })).body.code).toBe("invalid-snapshot");
    const mine = await upload(sponsor, await pack({ "a": "1" }));
    expect((await call(other, "POST", "snapshots", { uploadId: mine })).status).toBe(404);
    for (const source of [{ kind: "git", commit: "main" }, { kind: "git", commit: "a".repeat(40), url: "https://token@github.com/a/b" }, { kind: "github", commit: "a".repeat(40) }, { kind: "git", commit: "a".repeat(40), url: "file:///etc" }]) {
      expect((await call(sponsor, "POST", "snapshots", { uploadId: mine, source })).status, JSON.stringify(source)).toBe(400);
    }
  });

  it("seals materials and work terms in the manifest and lets nobody change them after commitment", async () => {
    const task = await fundedTask({ access: "open", runtime: "Node.js 22", setup: "npm ci", test: "npm test" });
    const { rows: [{ content }] } = await pool.query("SELECT content FROM vector_competitive_manifests WHERE task_id = $1", [task.id]);
    const manifest = JSON.parse(content.toString());
    expect(manifest).toMatchObject({ schemaVersion: 5, work: { access: "open", test: "npm test" } });
    expect(manifest.materials.map((item: { name: string }) => item.name)).toEqual(["ledger", "prices.bin"]);
    expect(manifest.materials[0].repository).toMatchObject({ treeDigest: (await readSnapshot(pieces(await pack(project)))).treeDigest, source: { commit: "a".repeat(40) } });
    expect(manifest.materials[1].sha256).toBe(sha256(data));
    expect((await call(sponsor, "DELETE", `tasks/${task.id}/materials/${task.materials[0].id}`, undefined, { "if-match": `"${task.revision}"` })).status).toBe(409);
    await expect(pool.query("DELETE FROM vector_task_materials WHERE task_id = $1", [task.id])).rejects.toThrow("sealed");
    await expect(pool.query("DELETE FROM vector_snapshots")).rejects.toThrow();
    // The sweep leaves everything a task uses, and removes snapshots nothing uses.
    await snapshot(sponsor, { "unused.txt": "unused" });
    await sweepStorage(0);
    expect((await pool.query("SELECT FROM vector_snapshots WHERE file_count = 1")).rowCount).toBe(0);
    expect((await send(sponsor, "GET", `materials/${task.id}/${task.materials[0].id}`)).status).toBe(200);
  });

  it("shows open materials before reserving: list, tree, single files, ranges and verified downloads", async () => {
    const task = await fundedTask({ access: "open" });
    const { task: seen } = (await call(visitor, "GET", `discovery/${task.id}`)).body;
    expect(seen.materials.map((item: { name: string }) => item.name)).toEqual(["ledger", "prices.bin", "sample.csv"]);
    const [repository, file, document] = seen.materials;
    const tree = (await call(visitor, "GET", `materials/${task.id}/${repository.id}/tree`)).body;
    expect(tree.files).toHaveLength(Object.keys(project).length);
    expect(treeDigest(tree.files)).toBe(repository.repository.treeDigest);
    for (const [path, content] of Object.entries(project)) {
      const response = await send(visitor, "GET", `materials/${task.id}/${repository.id}?path=${encodeURIComponent(path)}`);
      expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.from(content)), path).toBe(true);
      expect(response.headers.get("content-disposition")).toContain("attachment");
      expect(response.headers.get("content-security-policy")).toContain("sandbox");
    }
    const part = await send(visitor, "GET", `materials/${task.id}/${file.id}`, undefined, { range: "bytes=1000-" });
    expect([part.status, part.headers.get("content-range")]).toEqual([206, "bytes 1000-2999/3000"]);
    expect(Buffer.from(await part.arrayBuffer()).equals(data.subarray(1000))).toBe(true);
    expect(await (await send(visitor, "GET", `materials/${task.id}/${document.id}`)).text()).toBe("a,b\n1,2\n");
    expect((await readSnapshot(pieces(Buffer.from(await (await send(visitor, "GET", `materials/${task.id}/${repository.id}`)).arrayBuffer())))).treeDigest).toBe(repository.repository.treeDigest);
    for (const [path, status] of [[`${repository.id}?path=nope`, 404], [`${file.id}?path=a`, 404], [`${file.id}/tree`, 404], [`${randomUUID()}`, 404], [`${repository.id}?x=1`, 400]] as const) expect((await send(visitor, "GET", `materials/${task.id}/${path}`)).status, path).toBe(status);
    expect((await send(visitor, "GET", `materials/${task.id}/${file.id}`, undefined, { range: "bytes=9999-" })).status).toBe(416);
    expect((await send(visitor, "GET", `materials/${task.id}/${file.id}`, undefined, { range: "bytes=-5" })).status).toBe(416);
  });

  it("keeps participant-only materials from everyone who has not reserved, and names nothing", async () => {
    const task = await fundedTask({ access: "participants", summary: "A small TypeScript ledger with tests." });
    const { task: seen } = (await call(visitor, "GET", `discovery/${task.id}`)).body;
    expect(seen.materials).toBeNull();
    expect(seen.work.summary).toContain("TypeScript ledger");
    expect(seen.feasibility).toMatchObject({ count: 3, repository: { fileCount: Object.keys(project).length } });
    for (const secret of ["money", "prices.bin", "sample.csv", "日本語"]) expect(JSON.stringify(seen)).not.toContain(secret);
    const [repository, file] = task.materials;
    const paths = [`materials/${task.id}`, `materials/${task.id}/${file.id}`, `materials/${task.id}/${repository.id}`, `materials/${task.id}/${repository.id}/tree`, `materials/${task.id}/${repository.id}?path=package.json`, `materials/${task.id}/${task.inputs[0].id}`];
    for (const who of [visitor, other]) for (const path of paths) expect((await send(who, "GET", path)).status, path).toBe(404);
    // Unknown and forbidden look the same.
    const forbidden = await call(visitor, "GET", paths[1]);
    expect(await call(visitor, "GET", `materials/${randomUUID()}/${file.id}`)).toEqual(forbidden);
    for (const who of [sponsor, primary, backup]) for (const path of paths) expect((await send(who, "GET", path)).status, path).toBe(200);
    // An agent credential of the sponsor or a reviewer does not carry those roles, and a revoked reviewer loses access.
    for (const who of [sponsor, primary]) expect((await handleCompetitiveRequest(new Request(`http://localhost/api/marketplace/v2/${paths[1]}`, { headers: { authorization: `Bearer ${who.credential}` } }))).status).toBe(404);
    await pool.query("UPDATE vector_reviewer_grants SET revoked_at = now(), revoked_by = 'test' WHERE user_id = $1 AND revoked_at IS NULL", [backup.id]);
    expect((await send(backup, "GET", paths[1])).status).toBe(404);
    await pool.query("INSERT INTO vector_reviewer_grants (user_id, granted_by, granted_at) VALUES ($1, 'test', now())", [backup.id]);
    expect((await call(entrant, "POST", `discovery/${task.id}/reserve`, { manifestHash: task.manifestHash })).status).toBe(200);
    for (const path of paths) expect((await send(entrant, "GET", path)).status, path).toBe(200);
    expect((await call(entrant, "GET", `discovery/${task.id}`)).body.task.materials).toHaveLength(3);
    await call(entrant, "POST", `discovery/${task.id}/release`, {});
    for (const path of paths) expect((await send(entrant, "GET", path)).status, path).toBe(404);
  });

  it("does not show an unfunded or closed task's open materials to visitors", async () => {
    const task = await fundedTask({ access: "open" });
    const path = `materials/${task.id}/${task.materials[1].id}`;
    const { rows: [{ escrow_key }] } = await pool.query("SELECT escrow_key FROM vector_competitive_funding WHERE task_id = $1", [task.id]);
    const escrow = chain.escrows.get(escrow_key)!;
    chain.escrows.delete(escrow_key);
    chain.head += BigInt(1);
    expect((await send(visitor, "GET", path)).status).toBe(404);
    chain.escrows.set(escrow_key, { ...escrow, status: 2 });
    chain.head += BigInt(1);
    expect((await send(visitor, "GET", path)).status).toBe(404);
    expect((await send(sponsor, "GET", path)).status).toBe(200);
  });

  it("checks draft materials: one repository, unique names, ownership, revision, and a summary for closed materials", async () => {
    const { body: { snapshot: made } } = await snapshot(sponsor, { "a": "1" });
    const { body: { snapshot: foreign } } = await snapshot(other, { "a": "2" });
    let { task } = (await call(sponsor, "POST", "tasks", agreement({ access: "participants" }))).body;
    const attach = async (body: unknown, who = sponsor, match = task.revision) => call(who, "POST", `tasks/${task.id}/materials`, body, { "if-match": `"${match}"` });
    expect((await attach({ kind: "repository", name: "code", snapshotId: foreign.id })).status).toBe(404);
    expect((await attach({ kind: "repository", name: "code", snapshotId: made.id }, other)).status).toBe(404);
    expect((await attach({ kind: "repository", name: "../code", snapshotId: made.id })).status).toBe(400);
    task = (await attach({ kind: "repository", name: "code", snapshotId: made.id })).body.task;
    expect((await attach({ kind: "file", name: "data", uploadId: randomUUID() }, sponsor, task.revision - 1)).body.code).toBe("revision-conflict");
    expect((await attach({ kind: "repository", name: "again", snapshotId: made.id })).status).toBe(409);
    expect((await attach({ kind: "file", name: "code", uploadId: await upload(sponsor, Buffer.from("x")) })).status).toBe(409);
    expect((await call(sponsor, "POST", `tasks/${task.id}/commit`, {}, { "if-match": `"${task.revision}"` })).body.error).toContain("Describe the materials");
    task = (await call(sponsor, "DELETE", `tasks/${task.id}/materials/${task.materials[0].id}`, undefined, { "if-match": `"${task.revision}"` })).body.task;
    expect(task.materials).toEqual([]);
  });

  describe("GitHub import", () => {
    const commit = "c".repeat(40);
    /** What codeload serves: a gzipped tar below one directory. */
    const served = async (files: Files, extra?: (directory: string) => Promise<void>) => {
      const directory = await mkdtemp(join(tmpdir(), "vector-codeload-"));
      try {
        for (const [path, content] of Object.entries(files)) { await mkdir(dirname(join(directory, `hello-${commit}`, path)), { recursive: true }); await writeFile(join(directory, `hello-${commit}`, path), content); }
        await extra?.(join(directory, `hello-${commit}`));
        return execFileSync("tar", ["-czf", "-", "-C", directory, `hello-${commit}`]);
      } finally { await rm(directory, { recursive: true, force: true }); }
    };
    /** `tree`: what the API says the commit holds; null when it does not answer. */
    const github = (answer: () => Response, tree: Files | null = null) => { const real = fetch; const asked: string[] = []; vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) => { if (String(url).includes("/git/trees/")) return Promise.resolve(tree ? Response.json({ truncated: false, tree: Object.entries(tree).map(([path, content]) => ({ path, type: "blob", mode: "100644", sha: createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex") })) }) : new Response("", { status: 403 })); if (String(url).startsWith("https://api.github.com/")) return Promise.resolve(Response.json({ status: "ahead", sha: commit })); if (!String(url).includes("codeload.github.com")) return real(url, init); asked.push(String(url)); return Promise.resolve(answer()); }); return asked; };
    const run = (repository: unknown = "octo/hello", at: unknown = commit) => call(sponsor, "POST", "snapshots", { github: { repository, commit: at } });

    it("imports the exact commit, and reports links it cannot represent", async () => {
      const body = await served(project, async directory => symlink("package.json", join(directory, "link.json")));
      const asked = github(() => new Response(new Uint8Array(body)), project);
      const { status, body: { snapshot: made } } = await run();
      expect(status).toBe(201);
      expect(asked).toEqual([`https://codeload.github.com/octo/hello/tar.gz/${commit}`]);
      expect(made).toMatchObject({ treeDigest: (await readSnapshot(pieces(await pack(project)))).treeDigest, source: { kind: "github", url: "https://github.com/octo/hello", commit, onDefaultBranch: true, omitted: ["link.json"] } });
    });

    it("reads what Git itself writes: a header for the whole archive, long paths and executable files", async () => {
      const files: Files = { "run.sh": "#!/bin/sh\n", [`${"deep/".repeat(12)}${"n".repeat(120)}.txt`]: "long\n", "empty": "" };
      const directory = await mkdtemp(join(tmpdir(), "vector-git-"));
      try {
        for (const [path, content] of Object.entries(files)) { await mkdir(dirname(join(directory, path)), { recursive: true }); await writeFile(join(directory, path), content); }
        await chmod(join(directory, "run.sh"), 0o755);
        const git = (...args: string[]) => execFileSync("git", ["-C", directory, "-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
        git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "first");
        const body = git("archive", "--format=tar.gz", `--prefix=hello-${commit}/`, "HEAD");
        github(() => new Response(new Uint8Array(body)), files);
        const { status, body: { snapshot: made } } = await run();
        expect(status).toBe(201);
        expect(made.treeDigest).toBe((await readSnapshot(pieces(await pack(files, ["run.sh"])))).treeDigest);
        // Half a download is not a smaller repository.
        github(() => new Response(new Uint8Array(body.subarray(0, body.length - 30))), files);
        expect((await run()).status).toBe(502);
      } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it("fixes a branch to the commit it names now", async () => {
      const body = await served(project);
      const asked = github(() => new Response(new Uint8Array(body)), project);
      const { status, body: { snapshot: made } } = await run("octo/hello", "release/1.0");
      expect([status, made.source.commit]).toEqual([201, commit]);
      expect(asked).toEqual([`https://codeload.github.com/octo/hello/tar.gz/${commit}`]);
    });

    it("refuses an archive that differs from the commit", async () => {
      const archive = (files: Files) => served(files).then(body => () => new Response(new Uint8Array(body)));
      github(await archive({ "a.txt": "a\r\n" }), { "a.txt": "a\n" });
      expect((await run()).body.error).toContain(".gitattributes");
      github(await archive({ "a.txt": "a" }), { "a.txt": "a", "left-out.txt": "b" });
      expect((await run()).status).toBe(422);
      // Without GitHub's own list nothing shows that the archive is complete.
      github(await archive({ "a.txt": "a" }));
      expect((await run()).body.error).toContain("could not be checked");
    });

    it("explains refusals and never follows the request to another host", async () => {
      github(() => new Response("", { status: 404 }));
      expect((await run()).body.error).toContain("no public repository");
      expect((await run("octo/hello", "../main")).status).toBe(400);
      expect((await run("https://169.254.169.254/a/b")).status).toBe(400);
      github(() => new Response(new Uint8Array(randomBytes(500))));
      expect((await run()).status).toBe(502);
      const zeros = await served({ "big.bin": Buffer.alloc(3 * 1024 * 1024) });
      expect(zeros.length).toBeLessThan(100_000);
      github(() => new Response(new Uint8Array(zeros)));
      vi.stubEnv("VECTOR_MAX_UPLOAD_MIB", "1");
      expect((await run()).status).toBe(413);
      vi.stubEnv("VECTOR_MAX_UPLOAD_MIB", "");
    });
  });
});
