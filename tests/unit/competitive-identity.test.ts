/**
 * Relational identity (migration 011): the legacy JSON accounts are copied exactly, the pilot store round-trips
 * through the tables, and competitive authentication reads only the caller's rows with the pilot's error semantics.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";
import { poolFor } from "../../lib/pilot-server/store";
import { disposableSchema, person, seedPeople, testDatabaseUrl } from "../support/pg-fixture";

const hash = (char: string) => char.repeat(64);
const passwordHash = `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}`;

describe.skipIf(!testDatabaseUrl)("migration 011 moves identity out of the JSON state row", () => {
  it("copies accounts, sessions, credentials and grant history exactly, then forbids writing them back", async () => {
    const { pool, database } = await disposableSchema(testDatabaseUrl!, "identity_legacy");
    try {
      const schema = (await pool.query("SELECT current_schema() AS s")).rows[0].s;
      await pool.query(`DROP SCHEMA ${schema} CASCADE`);
      await pool.query(`CREATE SCHEMA ${schema}`);
      const migrations = (await readdir(join("db", "migrations"))).filter(file => /^\d+_.+\.sql$/.test(file)).sort();
      for (const file of migrations.filter(file => file < "011")) await pool.query(await readFile(join("db", "migrations", file), "utf8"));
      const at = "2026-11-01T10:00:00.000Z";
      const users = [
        { id: "legacy-admin-01", name: "Admin", email: "admin@example.test", createdAt: at, passwordHash, role: "admin", emailVerifiedAt: at },
        { id: "legacy-member-01", name: "Member", email: "member@example.test", createdAt: at, passwordHash, role: "member", emailVerifiedAt: at,
          passwordResetTokenHash: hash("a"), passwordResetExpiresAt: "2026-11-02T10:00:00.000Z" },
        { id: "legacy-member-02", name: "No role", email: "norole@example.test", createdAt: at, passwordHash },
      ];
      const legacy = {
        users,
        sessions: [{ tokenHash: hash("b"), userId: "legacy-member-01", createdAt: at, expiresAt: "2026-11-08T10:00:00.000Z" }],
        apiTokens: [{ id: "legacy-token-01", userId: "legacy-member-01", name: "old", tokenHash: hash("c"), prefix: "vec_abcdefgh", createdAt: at }],
        marketplaceCredentials: [{ id: randomUUID(), userId: "legacy-member-01", name: "agent", tokenHash: hash("d"), prefix: "vec_ext_abcdefgh",
          scopes: ["tasks:read", "submissions:write"], createdAt: at, expiresAt: "2026-12-01T10:00:00.000Z", revokedAt: "2026-11-05T10:00:00.000Z" }],
        reviewerGrants: [
          { userId: "legacy-member-01", grantedBy: "legacy-admin-01", grantedAt: at, revokedBy: "legacy-admin-01", revokedAt: "2026-11-03T10:00:00.000Z" },
          { userId: "legacy-member-01", grantedBy: "legacy-admin-01", grantedAt: "2026-11-04T10:00:00.000Z" },
        ],
      };
      await pool.query("UPDATE vector_pilot_state SET payload = payload || $1::jsonb WHERE id = 1", [JSON.stringify(legacy)]);
      const { validateState } = await import("../../lib/pilot-server/store");
      const before = validateState((await pool.query("SELECT payload FROM vector_pilot_state WHERE id = 1")).rows[0].payload);
      for (const file of migrations.filter(file => file >= "011")) await pool.query(await readFile(join("db", "migrations", file), "utf8"));

      const { rows: [{ payload }] } = await pool.query("SELECT payload FROM vector_pilot_state WHERE id = 1");
      for (const key of ["users", "sessions", "apiTokens", "marketplaceCredentials", "reviewerGrants"]) expect(payload).not.toHaveProperty(key);
      const { loadIdentity } = await import("../../lib/pilot-server/identity-store");
      const identity = await loadIdentity(pool);
      // A missing role was always treated as "member"; it is now explicit.
      expect(identity.users).toEqual([users[0], users[1], { ...users[2], role: "member" }]);
      expect(identity.sessions).toEqual(before.sessions);
      expect(identity.apiTokens).toEqual(before.apiTokens);
      expect(identity.marketplaceCredentials).toEqual(before.marketplaceCredentials);
      expect(identity.reviewerGrants).toEqual(before.reviewerGrants);
      await expect(pool.query(`UPDATE vector_pilot_state SET payload = payload || '{"users":[]}'::jsonb WHERE id = 1`)).rejects.toThrow(/identity_normalized/);
      await expect(pool.query("INSERT INTO vector_reviewer_grants (user_id, granted_by, granted_at) VALUES ('legacy-member-01', 'legacy-admin-01', now())")).rejects.toThrow(/reviewer_grants_active/);
    } finally { await poolFor(database).end(); }
  }, 30_000);
});

describe.skipIf(!testDatabaseUrl)("relational identity in use", () => {
  let pool: pg.Pool;
  let database: string;
  const alice = person("identity-alice", true);
  const bob = person("identity-bob");

  beforeAll(async () => {
    ({ pool, database } = await disposableSchema(testDatabaseUrl!, "identity"));
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("VECTOR_STORAGE", "postgres");
    await seedPeople([alice, bob]);
  });
  afterAll(async () => { vi.unstubAllEnvs(); await poolFor(database).end(); });

  it("round-trips pilot mutations through the tables and writes only changed rows", async () => {
    const { getPilotStore } = await import("../../lib/pilot-server/store");
    const state = await getPilotStore().read();
    expect(state.users.map(user => user.id)).toEqual(expect.arrayContaining(["fixture-admin", alice.id, bob.id]));
    expect(state.reviewerGrants.filter(grant => !grant.revokedAt).map(grant => grant.userId)).toEqual([alice.id]);
    const { rows: [{ xmin: before }] } = await pool.query("SELECT xmin::text FROM vector_accounts WHERE id = $1", [bob.id]);
    await getPilotStore().mutate(next => { next.users.find(user => user.id === alice.id)!.name = "Alice Renamed"; });
    const { rows } = await pool.query("SELECT id, name, xmin::text FROM vector_accounts WHERE id = ANY($1) ORDER BY id", [[alice.id, bob.id]]);
    expect(rows.find(row => row.id === alice.id).name).toBe("Alice Renamed");
    expect(rows.find(row => row.id === bob.id).xmin).toBe(before);
    expect((await pool.query("SELECT payload ? 'users' AS present FROM vector_pilot_state")).rows[0].present).toBe(false);
  });

  it("tells an account whether it can be asked to review", async () => {
    const { handlePilotRequest } = await import("../../lib/pilot-server/http");
    const session = async (token?: string) => (await (await handlePilotRequest(new Request("http://localhost:3000/api/pilot/auth", { headers: token ? { cookie: `vector_pilot_session=${token}` } : {} }))).json()).user;
    expect(await session(alice.session)).toMatchObject({ id: alice.id, reviews: true });
    expect(await session(bob.session)).toMatchObject({ id: bob.id, reviews: false });
    expect(await session()).toBe(null);
    await pool.query("UPDATE vector_reviewer_grants SET revoked_at = now(), revoked_by = 'fixture-admin' WHERE user_id = $1", [alice.id]);
    expect(await session(alice.session)).toMatchObject({ reviews: false });
    await pool.query("UPDATE vector_reviewer_grants SET revoked_at = NULL, revoked_by = NULL WHERE user_id = $1", [alice.id]);
    // An administrator never reviews, whatever else is recorded.
    await pool.query("UPDATE vector_accounts SET role = 'admin' WHERE id = $1", [alice.id]);
    expect(await session(alice.session)).toMatchObject({ reviews: false });
    await pool.query("UPDATE vector_accounts SET role = 'member' WHERE id = $1", [alice.id]);
  });

  it("tells the owner of a key when it was used last, and nobody else", async () => {
    const { admit } = await import("../../lib/competitive/admission");
    const { lookupToken } = await import("../../lib/competitive/identity");
    const { listApiTokens } = await import("../../lib/pilot-server/marketplace-access");
    const used = async (session: string) => (await listApiTokens(session)).tokens.map(item => item.lastUsedAt), since = Date.now();
    expect(await used(bob.session)).toEqual([null]);
    // A person who looks at the page does not use the key.
    await admit(bob.session, "read");
    expect(await used(bob.session)).toEqual([null]);
    // An operation that still holds the key's row does not keep the next request waiting.
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await lookupToken(holder, bob.credential, true);
      await admit(bob.credential, "read");
    } finally { await holder.query("ROLLBACK"); holder.release(); }
    const [first] = await used(bob.session);
    expect(Date.parse(first!)).toBeGreaterThan(since - 5_000);
    expect(await used(alice.session)).toEqual([null]);
    // Many requests in a row write it once. A later one writes it again.
    await Promise.all(Array.from({ length: 6 }, () => admit(bob.credential, "read")));
    expect(await used(bob.session)).toEqual([first]);
    await pool.query("UPDATE vector_credential_use SET last_used_at = last_used_at - interval '1 hour'");
    await admit(bob.credential);
    expect(Date.parse((await used(bob.session))[0]!)).toBeGreaterThanOrEqual(Date.parse(first!));
    // The list never has the key itself, or what it could be recognised by.
    const [listed] = (await listApiTokens(bob.session)).tokens;
    expect(Object.keys(listed).sort()).toEqual(["createdAt", "expiresAt", "id", "lastUsedAt", "name", "prefix", "revokedAt", "scopes"]);
    // A key that does not count any more is not used either.
    await pool.query("UPDATE vector_credential_use SET last_used_at = '2026-01-01T00:00:00Z'");
    await pool.query("UPDATE vector_marketplace_credentials SET revoked_at = now() WHERE user_id = $1", [bob.id]);
    await admit(bob.credential);
    expect(await used(bob.session)).toEqual(["2026-01-01T00:00:00.000Z"]);
    await pool.query("UPDATE vector_marketplace_credentials SET revoked_at = NULL WHERE user_id = $1", [bob.id]);
    await expect(listApiTokens(bob.credential)).rejects.toThrow("Sign in to continue.");
    await expect(listApiTokens()).rejects.toThrow("Sign in to continue.");
  });

  it("authenticates with the pilot's semantics against the caller's own rows", async () => {
    const { authorize, lookupToken, reviewerDirectory } = await import("../../lib/competitive/identity");
    expect(authorize(await lookupToken(pool, alice.session)).id).toBe(alice.id);
    expect(authorize(await lookupToken(pool, alice.credential), "tasks:read").id).toBe(alice.id);
    expect(() => authorize({ external: false, principal: null })).toThrow("Sign in to continue.");
    await expect(lookupToken(pool, alice.credential).then(lookup => authorize(lookup))).rejects.toThrow("Sign in to continue.");
    expect(() => authorize({ external: true, principal: null }, "tasks:read")).toThrow("invalid, expired or revoked");
    await expect(lookupToken(pool, alice.credential).then(lookup => authorize(lookup, "reservations:write"))).rejects.toThrow("lacks the required marketplace permission");
    await pool.query("UPDATE vector_account_sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", [bob.id]);
    await expect(lookupToken(pool, bob.session).then(lookup => authorize(lookup))).rejects.toThrow("Sign in to continue.");
    await pool.query("UPDATE vector_marketplace_credentials SET revoked_at = now() WHERE user_id = $1", [bob.id]);
    await expect(lookupToken(pool, bob.credential).then(lookup => authorize(lookup, "tasks:read"))).rejects.toThrow("invalid, expired or revoked");
    await pool.query("UPDATE vector_accounts SET email_verified_at = NULL WHERE id = $1", [alice.id]);
    await expect(lookupToken(pool, alice.session).then(lookup => authorize(lookup))).rejects.toThrow("Verify your email");
    await expect(lookupToken(pool, alice.credential).then(lookup => authorize(lookup, "tasks:read"))).rejects.toThrow("Verify your email before using marketplace credentials.");
    expect((await reviewerDirectory(pool)).has(alice.id)).toBe(false);
    await pool.query("UPDATE vector_accounts SET email_verified_at = now() WHERE id = $1", [alice.id]);
    expect([...(await reviewerDirectory(pool)).keys()]).toEqual([alice.id]);
  });

  it("makes a revocation wait for an operation that already authenticated with the credential", async () => {
    const { listTasks } = await import("../../lib/competitive/service");
    const { lookupToken } = await import("../../lib/competitive/identity");
    const holder = await pool.connect();
    try {
      await holder.query("BEGIN");
      await lookupToken(holder, alice.session, true);
      const revoke = pool.query("DELETE FROM vector_account_sessions WHERE user_id = $1", [alice.id]);
      const state = await Promise.race([revoke.then(() => "revoked"), new Promise(resolve => setTimeout(() => resolve("waiting"), 300))]);
      expect(state).toBe("waiting");
      await holder.query("COMMIT");
      await revoke;
    } finally { holder.release(); }
    await expect(listTasks(alice.session)).rejects.toThrow("Sign in to continue.");
  });
});
