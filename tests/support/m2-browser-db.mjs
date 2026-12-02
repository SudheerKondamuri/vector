import { createHash } from "node:crypto";
import pg from "pg";

// This fixture is deliberately limited to an empty, dedicated loopback test DB.
const target = new URL(process.env.VECTOR_M2_BROWSER_DATABASE_URL);
if (!["postgres:", "postgresql:"].includes(target.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
  || target.pathname !== "/vector_m2_browser_test" || target.search) throw new Error("Use a disposable loopback vector_m2_browser_test database.");
const client = new pg.Client({ connectionString: target.toString() });
await client.connect();
try {
  await client.query("BEGIN");
  const { rows: [row] } = await client.query("SELECT payload FROM vector_pilot_state WHERE id = 1 FOR UPDATE");
  if (!row || row.payload.users.length) throw new Error("Migrate a fresh test database before seeding the M2 browser fixture.");
  const state = row.payload;
  const now = new Date().toISOString();
  const admin = "e2e-admin-0001";
  const names = ["E2E Administrator", "Test Primary", "Test Backup"];
  const ids = [admin, "e2e-primary-0001", "e2e-backup-0001"];
  state.users = ids.map((id, index) => ({ id, name: names[index], email: `${id}@example.test`, role: index === 0 ? "admin" : "member",
    emailVerifiedAt: now, createdAt: now, passwordHash: `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}` }));
  state.sessions = [{
    userId: admin, tokenHash: createHash("sha256").update(Buffer.alloc(32, 7).toString("base64url")).digest("hex"),
    createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  }];
  state.reviewerGrants = ids.slice(1).map(userId => ({ userId, grantedBy: admin, grantedAt: now }));
  await client.query("UPDATE vector_pilot_state SET payload = $1 WHERE id = 1", [state]);
  await client.query("COMMIT");
} finally {
  await client.end();
}
