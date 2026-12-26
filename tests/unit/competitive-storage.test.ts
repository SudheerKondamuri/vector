/**
 * Object storage and resumable uploads. The driver contract runs against a directory always and against a real
 * S3-compatible server when VECTOR_S3_TEST_ENDPOINT is set (tests/support/s3-server.sh). Upload rules run on PostgreSQL.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import { signedHeaders, S3Store } from "../../lib/storage/s3";
import { DirectoryStore, measure, objectStore, PART_BYTES, storeFromEnv, type ObjectStore } from "../../lib/storage/store";
import { appendPart, OBJECT_REFERENCES, storageLimits, sweepStorage } from "../../lib/storage/uploads";
import { boundedBody, handleCompetitiveRequest } from "../../lib/competitive/http";
import { configurationReport } from "../../lib/competitive/config";
import { sha256 } from "../../lib/platform/canonical";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, person, seedPeople, testDatabaseUrl } from "../support/pg-fixture";

const s3Env = { VECTOR_S3_ENDPOINT: process.env.VECTOR_S3_TEST_ENDPOINT, VECTOR_S3_BUCKET: process.env.VECTOR_S3_TEST_BUCKET, VECTOR_S3_REGION: process.env.VECTOR_S3_TEST_REGION,
  VECTOR_S3_ACCESS_KEY_ID: process.env.VECTOR_S3_TEST_ACCESS_KEY_ID, VECTOR_S3_SECRET_ACCESS_KEY: process.env.VECTOR_S3_TEST_SECRET_ACCESS_KEY };
const text = async (store: ObjectStore, digest: string, range?: { start: number; end: number }) => {
  const chunks: Buffer[] = [];
  for await (const chunk of await store.read(digest, range)) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
};

describe("request signing", () => {
  it("reproduces the published AWS Signature Version 4 example", () => {
    const headers = signedHeaders({ region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
      { method: "GET", url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"), headers: { range: "bytes=0-9" }, payloadHash: sha256("") }, new Date("2013-05-24T00:00:00Z"));
    expect(headers.authorization).toContain("Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  });
});

describe("configuration", () => {
  it("accepts one complete store and names what is wrong otherwise", () => {
    expect(storeFromEnv({})).toBeNull();
    expect(storeFromEnv({ VECTOR_OBJECT_STORE_DIR: "/srv/vector" })).toBeInstanceOf(DirectoryStore);
    expect(storeFromEnv({ VECTOR_S3_ENDPOINT: "http://127.0.0.1:1", VECTOR_S3_BUCKET: "vector", VECTOR_S3_ACCESS_KEY_ID: "a", VECTOR_S3_SECRET_ACCESS_KEY: "b" })).toBeInstanceOf(S3Store);
    expect(() => storeFromEnv({ VECTOR_OBJECT_STORE_DIR: "relative" })).toThrow("absolute");
    expect(() => storeFromEnv({ VECTOR_OBJECT_STORE_DIR: "/a", VECTOR_S3_ENDPOINT: "http://b" })).toThrow("not both");
    expect(() => storeFromEnv({ VECTOR_S3_ENDPOINT: "http://b" })).toThrow("VECTOR_S3_BUCKET");
    expect(() => new S3Store({ endpoint: "http://b/path", bucket: "vector", region: "r", accessKeyId: "a", secretAccessKey: "b" })).toThrow("without a path");
    expect(() => storageLimits({ VECTOR_MAX_UPLOAD_MIB: "0" })).toThrow("VECTOR_MAX_UPLOAD_MIB");
    expect(storageLimits({ VECTOR_MAX_UPLOAD_MIB: "2" }).objectBytes).toBe(2 * 1024 * 1024);
    expect(configurationReport({ DATABASE_URL: "postgres://x", VECTOR_OBJECT_STORE_DIR: "relative" }).problems.join()).toContain("VECTOR_OBJECT_STORE_DIR");
  });
});

describe("a request that stops arriving", () => {
  afterEach(() => { vi.useRealTimers(); });
  /** Sends `chunks` pieces, one every `seconds`, and then nothing more, without closing the connection. */
  const trickle = (chunks: number, seconds: number, close: boolean) => new Request("http://vector.test", { method: "POST", duplex: "half", body: new ReadableStream({
    async pull(controller) {
      if (!chunks) return close ? controller.close() : new Promise(() => undefined);
      await new Promise(done => setTimeout(done, seconds * 1000));
      chunks--;
      controller.enqueue(new TextEncoder().encode("part"));
    },
  }) } as RequestInit);

  it("is given up after a pause, and a slow one is not", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const slow = boundedBody(trickle(5, 15, true), 100);
    const broken = expect(boundedBody(trickle(2, 1, false), 100)).rejects.toMatchObject({ status: 408, code: "request-stalled" });
    await vi.advanceTimersByTimeAsync(80_000);
    expect(String(await slow)).toBe("part".repeat(5));
    await broken;
  });

  it("may have no body, and one that is too large is refused even if its connection breaks at that moment", async () => {
    expect(await boundedBody(new Request("http://vector.test"), 100)).toHaveLength(0);
    const large = new Request("http://vector.test", { method: "POST", duplex: "half", body: new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(101)); }, cancel() { throw new Error("The connection is gone."); },
    }) } as RequestInit);
    await expect(boundedBody(large, 100)).rejects.toMatchObject({ status: 413 });
  });
});

for (const kind of ["directory", "s3"] as const) {
  describe.skipIf(kind === "s3" && !s3Env.VECTOR_S3_ENDPOINT)(`${kind} store`, () => {
    let store: ObjectStore;
    let root = "";
    beforeAll(async () => {
      if (kind === "directory") store = new DirectoryStore(root = await mkdtemp(join(tmpdir(), "vector-store-")));
      else store = storeFromEnv(s3Env)!;
      await store.check();
    });
    afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

    it("assembles parts, publishes under the measured digest and reads whole objects and ranges", async () => {
      const content = randomBytes(PART_BYTES + 12_345);
      const handle = await store.begin(randomUUID());
      const parts = [{ index: 0, tag: await store.part(handle, 0, content.subarray(0, PART_BYTES)) }, { index: 1, tag: await store.part(handle, 1, content.subarray(PART_BYTES)) }];
      const measured = await store.finish(handle, parts);
      expect(measured).toEqual({ sha256: sha256(content), sizeBytes: content.length });
      expect(await store.has(measured.sha256)).toBe(false);
      await store.promote(handle, measured.sha256);
      await store.promote(handle, measured.sha256);
      await store.discard(handle);
      await store.discard(handle);
      expect(await store.has(measured.sha256)).toBe(true);
      expect((await text(store, measured.sha256)).equals(content)).toBe(true);
      expect((await text(store, measured.sha256, { start: PART_BYTES - 5, end: PART_BYTES + 4 })).equals(content.subarray(PART_BYTES - 5, PART_BYTES + 5))).toBe(true);
      await store.remove(measured.sha256);
      expect(await store.has(measured.sha256)).toBe(false);
      await expect(store.read(measured.sha256).then(stream => measure(stream))).rejects.toThrow();
    }, 60_000);

    it("can finish again after an interruption between assembling and publishing", async () => {
      const content = randomBytes(1000);
      const handle = await store.begin(randomUUID());
      const parts = [{ index: 0, tag: await store.part(handle, 0, content) }];
      expect(await store.finish(handle, parts)).toEqual(await store.finish(handle, parts));
      await store.discard(handle);
    });

    it("refuses keys and handles it did not issue", async () => {
      await expect(async () => store.read("../../etc/passwd")).rejects.toThrow("SHA-256");
      await expect(async () => store.part("../escape", 0, Buffer.from("x"))).rejects.toThrow("staging handle");
    });
  });
}

describe.skipIf(!testDatabaseUrl)("resumable uploads on PostgreSQL", () => {
  let pool: pg.Pool;
  let database: string;
  let root: string;
  const [owner, other] = [person("up-owner"), person("up-other")];
  const reader = person("up-reader");
  const call = async (who: { credential: string }, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const raw = Buffer.isBuffer(body);
    const response = await handleCompetitiveRequest(new Request(`http://localhost/api/marketplace/v2/${path}`, { method, headers: { authorization: `Bearer ${who.credential}`,
      ...(body === undefined ? {} : { "content-type": raw ? "application/octet-stream" : "application/json" }), ...headers }, body: body === undefined ? undefined : raw ? new Uint8Array(body) : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  const begin = (content: Buffer, who = owner, digest = sha256(content)) => call(who, "POST", "uploads", { sizeBytes: content.length, sha256: digest });
  const append = (id: string, offset: number, part: Buffer, who = owner) => call(who, "PATCH", `uploads/${id}`, part, { "upload-offset": String(offset) });
  const complete = (id: string, who = owner) => call(who, "POST", `uploads/${id}/complete`, {});

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "storage"));
    root = await mkdtemp(join(tmpdir(), "vector-uploads-"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    vi.stubEnv("VECTOR_OBJECT_STORE_DIR", root);
    vi.stubEnv("VECTOR_COMPETITIVE_RATE_LIMITS", '{"write":10000}');
    await seedPeople([owner, other]);
    await seedPeople([reader], ["tasks:read"]);
  }, 30_000);
  afterEach(() => { OBJECT_REFERENCES.length = OBJECT_REFERENCES.filter(query => !query.includes("probe")).length; });
  afterAll(async () => { vi.unstubAllEnvs(); if (database) await poolFor(database).end(); if (root) await rm(root, { recursive: true, force: true }); });

  it("resumes an interrupted upload at the server's offset and verifies the whole file", async () => {
    const content = randomBytes(2 * PART_BYTES + 777);
    const { status, body } = await begin(content);
    expect(status).toBe(201);
    expect(body).toMatchObject({ state: "open", offset: 0, partBytes: PART_BYTES });
    expect((await append(body.id, 0, content.subarray(0, PART_BYTES))).body.offset).toBe(PART_BYTES);
    // The client lost its place: it asks, then continues. A repeated or misplaced part is refused with the right offset.
    expect((await call(owner, "GET", `uploads/${body.id}`)).body.offset).toBe(PART_BYTES);
    expect((await append(body.id, 0, content.subarray(0, PART_BYTES))).body).toMatchObject({ code: "upload-offset", fields: { offset: String(PART_BYTES) } });
    expect((await complete(body.id)).body.code).toBe("upload-incomplete");
    expect((await append(body.id, PART_BYTES, content.subarray(PART_BYTES, PART_BYTES + 10))).status).toBe(400);
    await append(body.id, PART_BYTES, content.subarray(PART_BYTES, 2 * PART_BYTES));
    expect((await append(body.id, 2 * PART_BYTES, content.subarray(2 * PART_BYTES))).body.offset).toBe(content.length);
    expect((await complete(body.id)).body.state).toBe("complete");
    expect((await complete(body.id)).body.state).toBe("complete");
    expect((await text(objectStore(), sha256(content))).equals(content)).toBe(true);
    expect(await readdir(join(root, "staging"))).not.toContain(body.id);
    expect((await append(body.id, content.length, Buffer.from("x"))).body.code).toBe("upload-complete");
  }, 60_000);

  it("rejects bytes that differ from the declared digest and publishes nothing", async () => {
    const digest = sha256("something else");
    const { body } = await begin(Buffer.from("tampered"), owner, digest);
    await append(body.id, 0, Buffer.from("tampered"));
    expect((await complete(body.id)).body.code).toBe("upload-rejected");
    expect((await complete(body.id)).body.code).toBe("upload-rejected");
    expect(await objectStore().has(digest)).toBe(false);
    expect(await readdir(join(root, "staging"))).not.toContain(body.id);
    expect((await pool.query("SELECT FROM vector_objects WHERE sha256 = $1", [digest])).rowCount).toBe(0);
  });

  it("lets only one of two simultaneous writers advance an upload", async () => {
    const content = randomBytes(PART_BYTES + 1);
    const { body } = await begin(content);
    const results = await Promise.all([0, 1, 2].map(() => append(body.id, 0, content.subarray(0, PART_BYTES))));
    expect(results.filter(result => result.status === 200)).toHaveLength(1);
    for (const lost of results.filter(result => result.status !== 200)) expect(["upload-busy", "upload-offset"]).toContain(lost.body.code);
    await append(body.id, PART_BYTES, content.subarray(PART_BYTES));
    expect((await complete(body.id)).body.state).toBe("complete");
  }, 30_000);

  it("keeps uploads private to their account and to credentials that may submit", async () => {
    const { body } = await begin(Buffer.from("mine"));
    for (const result of [await call(other, "GET", `uploads/${body.id}`), await append(body.id, 0, Buffer.from("mine"), other), await complete(body.id, other), await call(other, "DELETE", `uploads/${body.id}`)]) expect(result.status).toBe(404);
    expect((await begin(Buffer.from("x"), reader)).status).toBe(403);
    // A digest that exists elsewhere is accepted like any other: nothing reveals that the object is already stored.
    const known = await begin(Buffer.from("mine"), other);
    expect(known.status).toBe(201);
    expect(known.body.offset).toBe(0);
  });

  it("validates declarations and enforces the file, account and open-upload limits", async () => {
    for (const bad of [{ sizeBytes: 0, sha256: sha256("") }, { sizeBytes: 1.5, sha256: sha256("") }, { sizeBytes: 5, sha256: "abc" }, { sizeBytes: 5, sha256: sha256("a").toUpperCase() }]) {
      expect((await call(other, "POST", "uploads", bad)).status).toBe(400);
    }
    vi.stubEnv("VECTOR_MAX_UPLOAD_MIB", "1");
    expect((await call(other, "POST", "uploads", { sizeBytes: 1048577, sha256: sha256("a") })).status).toBe(413);
    vi.stubEnv("VECTOR_ACCOUNT_STORAGE_MIB", "1");
    expect((await call(other, "POST", "uploads", { sizeBytes: 1048576, sha256: sha256("a") })).body.code).toBe("storage-quota");
    // Bytes that could not be removed yet still count: cancelling does not free the allowance before the sweep does.
    const held = await call(other, "POST", "uploads", { sizeBytes: 600_000, sha256: sha256("held") });
    await call(other, "DELETE", `uploads/${held.body.id}`);
    await pool.query("UPDATE vector_uploads SET swept_at = NULL WHERE id = $1", [held.body.id]);
    expect((await call(other, "POST", "uploads", { sizeBytes: 600_000, sha256: sha256("held") })).body.code).toBe("storage-quota");
    await sweepStorage();
    expect((await call(other, "POST", "uploads", { sizeBytes: 600_000, sha256: sha256("held") })).status).toBe(201);
    vi.stubEnv("VECTOR_ACCOUNT_STORAGE_MIB", "");
    vi.stubEnv("VECTOR_MAX_UPLOAD_MIB", "");
    const opened = await Promise.all(Array.from({ length: 14 }, (_, index) => begin(Buffer.from(`many ${index}`), other)));
    expect(opened.filter(result => result.status === 201).length).toBeLessThanOrEqual(10);
    expect(opened.some(result => result.body.code === "too-many-uploads")).toBe(true);
    for (const result of opened) if (result.status === 201) expect((await call(other, "DELETE", `uploads/${result.body.id}`)).body.cancelled).toBe(true);
  });

  it("sweeps expired uploads and unreferenced objects, and keeps referenced and recent ones", async () => {
    const stored = async (label: string) => {
      const content = Buffer.from(label);
      const { body } = await begin(content);
      await append(body.id, 0, content);
      await complete(body.id);
      return sha256(content);
    };
    const [used, unused] = [await stored("used object"), await stored("unused object")];
    const abandoned = (await begin(Buffer.from("abandoned"))).body;
    await sweepStorage();
    expect([await objectStore().has(used), await objectStore().has(unused)]).toEqual([true, true]);
    await pool.query("UPDATE vector_uploads SET expires_at = clock_timestamp() - interval '1 minute' WHERE id = $1", [abandoned.id]);
    OBJECT_REFERENCES.push(`(/* probe */ $1 = '${used}')`);
    await sweepStorage(0);
    expect([await objectStore().has(used), await objectStore().has(unused)]).toEqual([true, false]);
    expect(await readdir(join(root, "staging"))).not.toContain(abandoned.id);
    expect((await append(abandoned.id, 0, Buffer.from("abandoned"))).body.code).toBe("upload-expired");
  });

  it("keeps an upload while its request lives, and only seconds longer", async () => {
    const { body } = await begin(Buffer.from("alive"));
    const left = async () => (await pool.query("SELECT extract(epoch FROM claimed_until - clock_timestamp())::float8 AS left FROM vector_uploads WHERE id = $1", [body.id])).rows[0].left;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      let arrive!: (bytes: Buffer) => void;
      const writing = appendPart(body.id, owner.credential, 0, () => new Promise(done => { arrive = done; }));
      while (!arrive) await new Promise(done => setTimeout(done, 5));
      expect(await left()).toBeLessThanOrEqual(20);
      await pool.query("UPDATE vector_uploads SET claimed_until = clock_timestamp() + interval '3 seconds' WHERE id = $1", [body.id]);
      // The answer to anybody else says when to come back, which is what the browser and the command line do.
      expect((await append(body.id, 0, Buffer.from("alive"))).body).toMatchObject({ code: "upload-busy", retryAfter: 3 });
      vi.advanceTimersByTime(5000);
      while (await left() < 15) await new Promise(done => setTimeout(done, 5));
      arrive(Buffer.from("alive"));
      expect((await writing).offset).toBe(5);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
    expect((await complete(body.id)).body.state).toBe("complete");
  });

  it("frees an upload whose writer died, and reports storage faults without internal detail", async () => {
    const { body } = await begin(Buffer.from("claimed"));
    await pool.query("UPDATE vector_uploads SET claim = $2, claimed_until = clock_timestamp() + interval '1 minute' WHERE id = $1", [body.id, randomUUID()]);
    expect((await append(body.id, 0, Buffer.from("claimed"))).body.code).toBe("upload-busy");
    await pool.query("UPDATE vector_uploads SET claimed_until = clock_timestamp() - interval '1 second' WHERE id = $1", [body.id]);
    await rm(join(root, "staging", body.id), { recursive: true });
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const failed = await append(body.id, 0, Buffer.from("claimed"));
    expect(failed).toMatchObject({ status: 503, body: { code: "storage-unavailable" } });
    expect(JSON.stringify(failed.body)).not.toContain(root);
    const { reference, text } = JSON.parse(String(log.mock.calls[0][0]));
    log.mockRestore();
    expect(text).toContain(root);
    expect(failed.body.error).toContain(`Reference: ${reference}.`);
    vi.stubEnv("VECTOR_OBJECT_STORE_DIR", "");
    expect((await begin(Buffer.from("x"))).body.code).toBe("storage-unavailable");
    vi.stubEnv("VECTOR_OBJECT_STORE_DIR", root);
    await writeFile(join(root, "staging", "not-an-upload"), "");
    expect(await new DirectoryStore(root).abandoned(new Date(Date.now() + 60_000))).not.toContain("not-an-upload");
  });
});
