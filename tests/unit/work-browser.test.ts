import { afterEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { applyChange, parseChangeDocument } from "../../lib/work/changes";
import { readSnapshot } from "../../lib/work/snapshot";
import { sha256 } from "../../lib/platform/canonical";
import { archiveBlob, changesInFolder, changeSetBlob, digest, formatBytes, readFolder, readText, uploadBlob } from "../../lib/app-data/work";

const chosen = (files: Record<string, string>) => Object.entries(files).map(([path, content]) => Object.defineProperty(new File([content], path.split("/").at(-1)!), "webkitRelativePath", { value: `project/${path}` }));
const snapshot = async (blob: Blob) => readSnapshot((async function* () { yield new Uint8Array(await blob.arrayBuffer()); })());
const entries = (files: Awaited<ReturnType<typeof snapshot>>["files"]) => files.map(({ path, mode, sizeBytes, sha256: hash }) => ({ path, mode, sizeBytes, sha256: hash }));

describe("work in the browser", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("packs a chosen folder as the archive the server accepts", async () => {
    const long = `src/${"deep/".repeat(40)}ünï.txt`;
    const { files, skipped } = readFolder(chosen({ "b.txt": "b", "a.txt": "", [long]: "long", ".git/config": "secret", "node_modules/x/i.js": "x", "web/node_modules/y.js": "y", ".DS_Store": "z" }));
    expect(skipped).toEqual(["node_modules/"]);
    const index = await snapshot(archiveBlob(files));
    expect(index.files.map(file => [file.path, file.sha256])).toEqual([["a.txt", sha256("")], ["b.txt", sha256("b")], [long, sha256("long")]]);
    expect(() => readFolder(chosen({ "sub/.git/config": "x" }))).toThrow(/\.git/);
  });

  it("finds what changed in a folder and packs exactly that", async () => {
    const original = await snapshot(archiveBlob([...readFolder(chosen({ "keep.txt": "same", "edit.txt": "old", "gone.txt": "x", "node_modules/own.js": "kept" })).files, { path: "node_modules/own.js", mode: "644", file: new Blob(["kept"]) }, { path: "run.sh", mode: "755", file: new Blob(["run"]) }]));
    const base = entries(original.files);
    // A generated directory that belongs to the repository counts as part of it, and an executable stays one.
    const { files } = readFolder(chosen({ "keep.txt": "same", "edit.txt": "new", "dir/add.txt": "added", "node_modules/own.js": "kept", "run.sh": "run" }), base);
    const changes = await changesInFolder(base, files);
    expect(changes.map(item => [item.path, item.change])).toEqual([["dir/add.txt", "added"], ["edit.txt", "modified"], ["gone.txt", "deleted"]]);
    const blob = changeSetBlob(original.treeDigest, changes, files);
    const archive = await snapshot(blob);
    const listed = archive.files.find(file => file.path === "change.json")!;
    const document = parseChangeDocument(await blob.slice(listed.offset, listed.offset + listed.sizeBytes).text());
    expect(applyChange(base, original.treeDigest, document, entries(archive.files)).changes).toEqual(changes);
  });

  it("uploads in parts, continues after a lost answer and gives up its upload when refused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true, advanceTimeDelta: 1000 });
    const content = randomBytes(25);
    let received = Buffer.alloc(0);
    let [lost, refuse] = [false, false];
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const method = init.method ?? "GET";
      calls.push(`${method} ${url.replace("/api/marketplace/v2/uploads", "")}`);
      const state = () => Response.json({ id: "u1", offset: received.length, state: "open", partBytes: 10 });
      if (method === "PATCH") {
        if (refuse) return Response.json({ error: "No.", code: "upload-expired" }, { status: 410 });
        expect(new Headers(init.headers).get("upload-offset")).toBe(String(received.length));
        received = Buffer.concat([received, Buffer.from(await (init.body as Blob).arrayBuffer())]);
        if (!lost) { lost = true; throw new TypeError("connection lost"); }
      }
      return state();
    });
    try {
      const steps: string[] = [];
      expect(await uploadBlob(new Blob([new Uint8Array(content)]), step => { steps.push(step); })).toBe("u1");
      expect(received.equals(content)).toBe(true);
      expect(calls).toEqual(["POST ", "PATCH /u1", "GET /u1", "PATCH /u1", "PATCH /u1", "POST /u1/complete"]);
      expect(new Set(steps)).toEqual(new Set(["reading", "sending"]));
      [received, refuse] = [Buffer.alloc(0), true];
      await expect(uploadBlob(new Blob([new Uint8Array(content)]))).rejects.toThrow("No.");
      expect(calls.at(-1)).toBe("DELETE /u1");
    } finally { vi.useRealTimers(); }
  });

  it("shows text only when it is text of a reasonable size", async () => {
    const serve = (body: BodyInit, status = 200) => vi.stubGlobal("fetch", async () => new Response(body, { status, headers: { "content-type": "application/json" } }));
    serve("héllo");
    expect(await readText("/x", 6)).toEqual({ text: "héllo" });
    serve(new Uint8Array([1, 0, 2]));
    expect(await readText("/x", 3)).toMatchObject({ reason: expect.stringContaining("binary") });
    serve(new Uint8Array([0xff, 0xfe, 0x41]));
    expect(await readText("/x", 3)).toMatchObject({ reason: expect.stringContaining("UTF-8") });
    expect(await readText("/x", 10_000_000)).toMatchObject({ reason: expect.stringContaining("too large") });
    serve('{"error":"Material not found."}', 404);
    await expect(readText("/x", 3)).rejects.toThrow("Material not found.");
    expect([0, 1, 1023, 1536, 5 * 1024 ** 2, 3 * 1024 ** 3].map(formatBytes)).toEqual(["0 bytes", "1 byte", "1023 bytes", "1.5 KB", "5.0 MB", "3.0 GB"]);
    const large = randomBytes(5 * 1024 * 1024);
    expect(await digest(new Blob([new Uint8Array(large)]))).toBe(sha256(large));
  });
});
