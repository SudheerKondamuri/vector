/** S3-compatible object store over fetch, signed with AWS Signature Version 4. Path-style addressing works with every service. */
import { createHash, createHmac } from "node:crypto";
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { measure, requireDigest, type ObjectStore, type StoredPart } from "./store.ts";

export interface S3Options { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string }
const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

/** Signs a request and returns its headers. `now` is a parameter so the published AWS test vectors can check it. */
export function signedHeaders(options: Omit<S3Options, "endpoint" | "bucket">, request: { method: string; url: URL; headers?: Record<string, string>; payloadHash: string }, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = `${stamp.slice(0, 8)}/${options.region}/s3/aws4_request`;
  const headers: Record<string, string> = { ...request.headers, host: request.url.host, "x-amz-content-sha256": request.payloadHash, "x-amz-date": stamp };
  const names = Object.keys(headers).map(name => name.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value.trim()]));
  const query = [...request.url.searchParams].map(([key, value]) => [encode(key), encode(value)]).sort(([a, x], [b, y]) => a < b ? -1 : a > b ? 1 : x < y ? -1 : 1)
    .map(([key, value]) => `${key}=${value}`).join("&");
  const canonical = [request.method, request.url.pathname, query, ...names.map(name => `${name}:${lower[name]}`), "", names.join(";"), request.payloadHash].join("\n");
  const signingKey = ["s3", "aws4_request"].reduce<Buffer>((key, part) => hmac(key, part), hmac(hmac(`AWS4${options.secretAccessKey}`, stamp.slice(0, 8)), options.region));
  const signature = createHmac("sha256", signingKey).update(["AWS4-HMAC-SHA256", stamp, scope, sha256(canonical)].join("\n")).digest("hex");
  const { host: _host, ...sent } = lower;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${options.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

export class S3Store implements ObjectStore {
  readonly kind = "s3" as const;
  private readonly options: S3Options;
  private readonly base: string;
  constructor(options: S3Options) {
    const url = new URL(options.endpoint);
    if (!["http:", "https:"].includes(url.protocol) || url.pathname !== "/" || url.search || url.username) throw new Error("VECTOR_S3_ENDPOINT must be an http(s) origin without a path.");
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket)) throw new Error("VECTOR_S3_BUCKET is not a valid bucket name.");
    this.options = options;
    this.base = `${url.origin}/${options.bucket}/`;
  }

  private async send(method: string, key: string, { query = {}, headers = {}, body, accept = [] }: { query?: Record<string, string>; headers?: Record<string, string>; body?: Buffer; accept?: number[] } = {}) {
    const url = new URL(this.base + key);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const response = await fetch(url, { method, body: body ? new Uint8Array(body) : undefined, redirect: "error", signal: AbortSignal.timeout(300_000),
      headers: signedHeaders(this.options, { method, url, headers, payloadHash: sha256(body ?? "") }) });
    if (!response.ok && !accept.includes(response.status)) {
      const code = /<Code>([A-Za-z0-9]{1,60})<\/Code>/.exec(await response.text().catch(() => ""))?.[1];
      throw new Error(`Object storage answered ${response.status}${code ? ` ${code}` : ""} to ${method}.`);
    }
    return response;
  }
  private handle(value: string) {
    const [id, uploadId] = [value.slice(0, 36), value.slice(37)];
    if (!/^[0-9a-f-]{36}$/.test(id) || !uploadId) throw new Error("Unknown staging handle.");
    return { key: `staging/${id}`, uploadId };
  }
  private object(digest: string) { return `objects/${requireDigest(digest).slice(0, 2)}/${digest}`; }

  async begin(id: string) {
    const text = await (await this.send("POST", `staging/${id}`, { query: { uploads: "" } })).text();
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(text)?.[1];
    if (!uploadId) throw new Error("Object storage did not open a multipart upload.");
    return `${id}:${uploadId.replaceAll("&amp;", "&")}`;
  }
  async part(handle: string, index: number, bytes: Buffer) {
    const { key, uploadId } = this.handle(handle);
    const response = await this.send("PUT", key, { query: { partNumber: String(index + 1), uploadId }, body: bytes });
    await response.body?.cancel();
    const tag = response.headers.get("etag");
    if (!tag) throw new Error("Object storage did not identify the stored part.");
    return tag;
  }
  async finish(handle: string, parts: StoredPart[]) {
    const { key, uploadId } = this.handle(handle);
    const body = `<CompleteMultipartUpload>${parts.map(part => `<Part><PartNumber>${part.index + 1}</PartNumber><ETag>${part.tag.replaceAll("&", "&amp;").replaceAll("<", "&lt;")}</ETag></Part>`).join("")}</CompleteMultipartUpload>`;
    // 404: an earlier attempt already assembled it. The bytes are measured below either way.
    const text = await (await this.send("POST", key, { query: { uploadId }, body: Buffer.from(body), accept: [404] })).text();
    // The service may report a failure inside a 200 response.
    const failed = /<Error>[\s\S]*?<Code>([A-Za-z0-9]+)<\/Code>/.exec(text)?.[1];
    if (failed && failed !== "NoSuchUpload") throw new Error(`Object storage could not assemble the upload: ${failed}.`);
    const response = await this.send("GET", key);
    return measure(Readable.fromWeb(response.body as ReadableStream));
  }
  async promote(handle: string, digest: string) {
    const { key } = this.handle(handle);
    const text = await (await this.send("PUT", this.object(digest), { headers: { "x-amz-copy-source": `/${this.options.bucket}/${key}` } })).text();
    if (text.includes("<Error>")) throw new Error("Object storage could not publish the object.");
  }
  async discard(handle: string) {
    const { key, uploadId } = this.handle(handle);
    await this.send("DELETE", key, { query: { uploadId }, accept: [404] });
    await this.send("DELETE", key, { accept: [404] });
  }
  async read(digest: string, range?: { start: number; end: number }) {
    const response = await this.send("GET", this.object(digest), range ? { headers: { range: `bytes=${range.start}-${range.end}` } } : {});
    if (range && response.status !== 206) { await response.body?.cancel(); throw new Error("Object storage ignored the requested range."); }
    return Readable.fromWeb(response.body as ReadableStream);
  }
  async has(digest: string) { return (await this.send("HEAD", this.object(digest), { accept: [404] })).ok; }
  async remove(digest: string) { await this.send("DELETE", this.object(digest), { accept: [404] }); }
  async check() { await (await this.send("GET", "", { query: { "list-type": "2", "max-keys": "1" } })).text(); }
}
