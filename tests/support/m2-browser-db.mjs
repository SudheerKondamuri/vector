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
  const { rows: [row] } = await client.query("SELECT count(*)::int AS count FROM vector_accounts");
  if (row.count) throw new Error("Migrate a fresh test database before seeding the M2 browser fixture.");
  const now = new Date().toISOString();
  const admin = "e2e-admin-0001";
  const names = ["E2E Administrator", "Test Primary", "Test Backup"];
  const ids = [admin, "e2e-primary-0001", "e2e-backup-0001"];
  for (const [index, id] of ids.entries()) await client.query(`INSERT INTO vector_accounts (id, name, email, created_at, password_hash, role, email_verified_at)
    VALUES ($1,$2,$3,$4,$5,$6,$4)`, [id, names[index], `${id}@example.test`, now, `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}`, index === 0 ? "admin" : "member"]);
  await client.query("INSERT INTO vector_account_sessions (token_hash, user_id, created_at, expires_at) VALUES ($1,$2,$3,$4)",
    [createHash("sha256").update(Buffer.alloc(32, 7).toString("base64url")).digest("hex"), admin, now, new Date(Date.now() + 3_600_000).toISOString()]);
  for (const id of ids.slice(1)) await client.query("INSERT INTO vector_reviewer_grants (user_id, granted_by, granted_at) VALUES ($1,$2,$3)", [id, admin, now]);
  await client.query("COMMIT");
} finally {
  await client.end();
}
