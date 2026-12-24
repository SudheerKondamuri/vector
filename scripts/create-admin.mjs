#!/usr/bin/env node
import { randomUUID, scryptSync } from "node:crypto";
import pg from "pg";

const { Client } = pg;
const connectionString = process.env.DATABASE_URL;
const email = process.env.VECTOR_ADMIN_EMAIL?.trim().toLowerCase();
const name = process.env.VECTOR_ADMIN_NAME?.trim();
const password = process.env.VECTOR_ADMIN_PASSWORD;

if (!connectionString || !email || !name || !password) {
  process.stderr.write("DATABASE_URL, VECTOR_ADMIN_EMAIL, VECTOR_ADMIN_NAME and VECTOR_ADMIN_PASSWORD are required.\n");
  process.exit(2);
}
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || name.length < 1 || name.length > 100 || password.length < 12 || password.length > 256) {
  process.stderr.write("The admin email, name or password is invalid.\n");
  process.exit(2);
}

const salt = Buffer.from(randomUUID().replaceAll("-", "").slice(0, 32), "hex").toString("hex");
const passwordHash = `scrypt$16384$8$1$${salt}$${scryptSync(password, Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("hex")}`;
const now = new Date().toISOString();
const userId = randomUUID();
const client = new Client({ connectionString, application_name: "vector-admin-bootstrap", connectionTimeoutMillis: 5000 });

try {
  await client.connect();
  await client.query("BEGIN");
  if (!(await client.query("SELECT FROM vector_pilot_state WHERE id = 1 FOR UPDATE")).rowCount) throw new Error("The production state row is missing. Run npm run migrate first.");
  if ((await client.query("SELECT 1 FROM vector_accounts WHERE email = $1", [email])).rowCount) throw new Error("An account with that email already exists.");
  await client.query("INSERT INTO vector_accounts (id, name, email, created_at, password_hash, role, email_verified_at) VALUES ($1,$2,$3,$4,$5,'admin',$4)", [userId, name, email, now, passwordHash]);
  await client.query("INSERT INTO vector_audit_events (actor_id, resource_type, resource_id, event_type, message) VALUES ($1, 'account', $1, 'account.admin-provisioned', 'Initial administrator provisioned by the deployment bootstrap command.')", [userId]);
  await client.query("COMMIT");
  process.stdout.write(`Provisioned verified administrator ${email}.\n`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => undefined);
  process.stderr.write(`${error instanceof Error ? error.message : "admin bootstrap failed"}\n`);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
