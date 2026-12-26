import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { attemptBuckets } from "../../lib/pilot-server/auth";
import { handlePilotRequest } from "../../lib/pilot-server/http";
import { clientAddress, trustedProxyHops } from "../../lib/platform/request";
import { getProductionConfig } from "../../lib/production/config";

const origin = "http://localhost:3000";
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vector-auth-throttle-"));
  process.env.VECTOR_DATA_DIR = directory;
  delete process.env.VECTOR_TRUSTED_PROXY_HOPS;
});

afterEach(async () => {
  delete process.env.VECTOR_DATA_DIR;
  delete process.env.VECTOR_TRUSTED_PROXY_HOPS;
  await rm(directory, { recursive: true, force: true });
});

function post(path: string, body: unknown, forwardedFor?: string) {
  return handlePilotRequest(new Request(`${origin}/api/pilot${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { origin, "content-type": "application/json", ...(forwardedFor ? { "x-forwarded-for": forwardedFor } : {}) },
  }));
}
const login = (email: string, password: string, forwardedFor?: string) => post("/auth/login", { email, password }, forwardedFor);
const register = async (email: string) => expect((await post("/auth/register", { email, name: "Owner", password: "a secure test password" })).status).toBe(201);
const withHeader = (value?: string) => new Request(origin, { headers: value === undefined ? {} : { "x-forwarded-for": value } });

describe("client address from a trusted proxy", () => {
  it("trusts no forwarding header unless proxy hops are configured", () => {
    expect(clientAddress(withHeader("203.0.113.9"), {})).toBeNull();
    expect(clientAddress(withHeader("203.0.113.9"), { VECTOR_TRUSTED_PROXY_HOPS: "0" })).toBeNull();
  });

  it("takes the entry appended by the nearest trusted proxy and ignores what the client prepended", () => {
    expect(clientAddress(withHeader("203.0.113.9"), { VECTOR_TRUSTED_PROXY_HOPS: "1" })).toBe("203.0.113.9");
    expect(clientAddress(withHeader("6.6.6.6, 203.0.113.9"), { VECTOR_TRUSTED_PROXY_HOPS: "1" })).toBe("203.0.113.9");
    expect(clientAddress(withHeader("6.6.6.6, 203.0.113.9, 10.0.0.2"), { VECTOR_TRUSTED_PROXY_HOPS: "2" })).toBe("203.0.113.9");
  });

  it("returns null for a missing, short or malformed header and for an invalid setting", () => {
    expect(clientAddress(withHeader(), { VECTOR_TRUSTED_PROXY_HOPS: "1" })).toBeNull();
    expect(clientAddress(withHeader("203.0.113.9"), { VECTOR_TRUSTED_PROXY_HOPS: "2" })).toBeNull();
    expect(clientAddress(withHeader("not-an-address"), { VECTOR_TRUSTED_PROXY_HOPS: "1" })).toBeNull();
    expect(clientAddress(withHeader("203.0.113.9:443"), { VECTOR_TRUSTED_PROXY_HOPS: "1" })).toBeNull();
    expect(clientAddress(withHeader("203.0.113.9"), { VECTOR_TRUSTED_PROXY_HOPS: "yes" })).toBeNull();
    expect(() => trustedProxyHops({ VECTOR_TRUSTED_PROXY_HOPS: "9" })).toThrow(/0 to 5/);
    expect(trustedProxyHops({})).toBe(0);
  });

  it("normalizes IPv4-mapped addresses and groups IPv6 clients by /64", () => {
    const env = { VECTOR_TRUSTED_PROXY_HOPS: "1" };
    expect(clientAddress(withHeader("::ffff:203.0.113.9"), env)).toBe("203.0.113.9");
    expect(clientAddress(withHeader("2001:db8:1:2::1"), env)).toBe("2001:0db8:0001:0002::/64");
    expect(clientAddress(withHeader("2001:DB8:1:2:ffff:ffff:ffff:ffff"), env)).toBe("2001:0db8:0001:0002::/64");
    expect(clientAddress(withHeader("::1"), env)).toBe("0000:0000:0000:0000::/64");
  });

  it("is validated with the production configuration", () => {
    const secret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "s".repeat(40);
    process.env.VECTOR_TRUSTED_PROXY_HOPS = "many";
    try { expect(() => getProductionConfig()).toThrow(/VECTOR_TRUSTED_PROXY_HOPS/); }
    finally { if (secret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = secret; }
  });
});

describe("sign-in throttling", () => {
  it("has no shared bucket that a few requests can exhaust", () => {
    for (const operation of ["login", "register"] as const) for (const source of [null, "203.0.113.9"]) {
      const shared = attemptBuckets(operation, "owner@example.com", source).filter(([label]) => !label.includes("owner@example.com") && !label.includes("203.0.113.9"));
      expect(shared).toHaveLength(1);
      const [, limit, windowMs] = shared[0];
      expect(limit / (windowMs / 60_000)).toBeGreaterThanOrEqual(120);
    }
  });

  it("does not lock other people out when someone fails many sign-ins (the previous global limit did after 60)", async () => {
    await register("owner@example.com");
    const failed = await Promise.all(Array.from({ length: 70 }, (_, index) => login(`absent-${index}@example.com`, "wrong password")));
    expect(failed.map(response => response.status)).toEqual(Array(70).fill(401));
    expect((await login("owner@example.com", "a secure test password")).status).toBe(200);
  }, 60_000);

  it("still limits guesses against one account, and forged forwarding headers do not reset that limit", async () => {
    await register("owner@example.com");
    const statuses = [];
    for (let index = 0; index < 9; index++) statuses.push((await login("owner@example.com", "wrong password", `198.51.100.${index}`)).status);
    expect(statuses.slice(0, 8).every(status => status === 401)).toBe(true);
    const blocked = await login("owner@example.com", "wrong password", "198.51.100.200");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  }, 30_000);

  it("behind a trusted proxy, one source's failures do not lock the account owner out", async () => {
    process.env.VECTOR_TRUSTED_PROXY_HOPS = "1";
    await register("owner@example.com");
    for (let index = 0; index < 8; index++) expect((await login("owner@example.com", "wrong password", "203.0.113.9")).status).toBe(401);
    expect((await login("owner@example.com", "wrong password", "203.0.113.9")).status).toBe(429);
    // A forged prefix does not move the attacker to a fresh bucket: the proxy-appended entry is used.
    expect((await login("owner@example.com", "wrong password", "6.6.6.6, 203.0.113.9")).status).toBe(429);
    expect((await login("owner@example.com", "a secure test password", "198.51.100.7")).status).toBe(200);
  }, 30_000);

  it("behind a trusted proxy, stops one source spraying many accounts without affecting other sources", async () => {
    process.env.VECTOR_TRUSTED_PROXY_HOPS = "1";
    await register("owner@example.com");
    const failed = await Promise.all(Array.from({ length: 60 }, (_, index) => login(`absent-${index}@example.com`, "wrong password", "203.0.113.9")));
    expect(failed.map(response => response.status)).toEqual(Array(60).fill(401));
    expect((await login("someone-new@example.com", "wrong password", "203.0.113.9")).status).toBe(429);
    expect((await login("owner@example.com", "a secure test password", "198.51.100.7")).status).toBe(200);
  }, 60_000);

  it("caps distributed guessing against one account across many sources", async () => {
    process.env.VECTOR_TRUSTED_PROXY_HOPS = "1";
    await register("owner@example.com");
    const failed = await Promise.all(Array.from({ length: 40 }, (_, index) => login("owner@example.com", "wrong password", `198.51.100.${index}`)));
    expect(failed.map(response => response.status)).toEqual(Array(40).fill(401));
    expect((await login("owner@example.com", "wrong password", "198.51.100.250")).status).toBe(429);
  }, 60_000);

  it("counts failures, not correct sign-ins: an owner who signs in repeatedly is never locked out", async () => {
    await register("owner@example.com");
    for (let index = 0; index < 12; index++) expect((await login("owner@example.com", "a secure test password")).status).toBe(200);
    // Failures still accumulate to the same limit afterwards.
    for (let index = 0; index < 8; index++) expect((await login("owner@example.com", "wrong password")).status).toBe(401);
    expect((await login("owner@example.com", "a secure test password")).status).toBe(429);
  }, 60_000);
});
