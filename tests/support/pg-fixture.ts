/**
 * Disposable PostgreSQL fixtures for competitive integration tests. Each suite gets its own schema in a
 * loopback vector_*test database, with every migration applied in order, and seeds rows through the real
 * triggers (draft → inputs → manifest seal → funding → confirmed observation → reservation → submission).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { keccak256, toHex } from "viem";
import { fundingKey } from "../../lib/competitive/funding";
import { agreementPolicies } from "../../lib/competitive/policies";
import { buildCommitment, hiddenCommitment } from "../../lib/competitive/commitment";
import type { AgreementDraft } from "../../lib/competitive/types";
import { sandboxProfile } from "../../lib/verification/profile";
import { canonicalJson, sha256 } from "../../lib/vector/canonical";
import { poolFor } from "../../lib/pilot-server/store";

export const testDatabaseUrl = process.env.VECTOR_COMPETITIVE_TEST_DATABASE_URL;

export async function disposableSchema(url: string, prefix: string) {
  const target = new URL(url);
  if (!["postgresql:", "postgres:"].includes(target.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
    || !/^\/vector_[a-z0-9_]*test$/.test(target.pathname) || target.search) throw new Error("Use a disposable loopback vector_*test database.");
  const schema = `${prefix}_${randomUUID().replaceAll("-", "")}`;
  const setup = new pg.Client({ connectionString: url });
  await setup.connect();
  try { await setup.query(`CREATE SCHEMA ${schema}`); } finally { await setup.end(); }
  target.searchParams.set("options", `-c search_path=${schema}`);
  const database = target.toString();
  const pool = poolFor(database);
  const applied: string[] = [];
  for (const file of (await readdir(join("db", "migrations"))).filter(name => /^\d+_.+\.sql$/.test(name)).sort()) {
    await pool.query(await readFile(join("db", "migrations", file), "utf8"));
    applied.push(file);
  }
  return { schema, database, pool, applied };
}

const wallet = (seed: string) => `0x${sha256(seed).slice(0, 40)}`;
/** The deterministic address the fixtures link for `wallet:${userId}` (seedSubmission, appoint). */
export const fixtureWallet = (userId: string) => wallet(`wallet:${userId}`);
export const fixtureProfile = { id: "local-fixture", version: 1, chainId: 31337, contractAddress: `0x${"c1".repeat(20)}`, tokenAddress: `0x${"7e".repeat(20)}` };

export interface SeedOptions {
  owner?: string;
  /** Reviewer accounts; `null` for both seals an agreement without reviewers (needs a version 4 profile with an attestor). */
  primary?: string | null; backup?: string | null;
  deliverables: { name: string; format: string }[];
  criteria: { id: string; method: string; deliverable: string; description?: string; config?: unknown }[];
  selection?: Record<string, unknown>;
  inputs?: { name: string; format: string; content: string; visibility?: "public" | "hidden" }[];
  /** Seal manifest schema 3 or 4 with the verification commitment (lib/competitive/commitment.ts) instead of schema 2. Schema 4 commits hidden material by salted commitment. */
  schema?: 2 | 3 | 4;
  /** Commit an earlier evaluator release instead of the current one (schema 3 and 4), as an agreement sealed before an upgrade. */
  evaluator?: { id: string; version: string; digest: string };
  deadline?: string; reviewHours?: number; challengeHours?: number; capacity?: number;
  /** Settlement profile sealed into the manifest (defaults to an inert fixture profile with no enabled deployment). */
  profile?: Record<string, unknown>;
  /** Funding-intent wallets (default: deterministic addresses derived from the task id). */
  wallets?: { sponsor: string; primary?: string; backup?: string };
  /** Stop after the manifest seal: no funding intent and no observation (a committed, unfunded task). */
  unfunded?: boolean;
  rewardAtomic?: string;
  /** Agreement title (default: "Fixture" and the id prefix). */
  title?: string;
  work?: Record<string, unknown>;
  /** Committed policies (default: the current provisional set). `null` seals a manifest committed before policies existed. */
  policies?: null;
  participation?: AgreementDraft["participation"];
}

/** Creates a committed, funded task whose latest confirmed observation is "funded" (or only committed with `unfunded`). */
export async function seedTask(pool: pg.Pool, options: SeedOptions) {
  const id = randomUUID();
  const owner = options.owner ?? "sponsor";
  const draft = { title: options.title ?? `Fixture ${id.slice(0, 8)}`, objective: "Fixture objective.", scope: "Fixture scope.", capacity: options.capacity ?? 5,
    submissionDeadline: options.deadline ?? "2030-01-01T00:00:00.000Z", reviewHours: options.reviewHours ?? 1, challengeHours: options.challengeHours ?? 1,
    primaryReviewerId: options.primary === undefined ? "reviewer-primary" : options.primary, backupReviewerId: options.backup === undefined ? "reviewer-backup" : options.backup, rewardAtomic: options.rewardAtomic ?? "1000000",
    deliverables: options.deliverables, criteria: options.criteria.map(item => ({ description: `Criterion ${item.id}.`, ...item })),
    selection: options.selection ?? { method: "first-valid" }, ...(options.participation ? { participation: options.participation } : {}), ...(options.work ? { work: options.work } : {}) };
  await pool.query("INSERT INTO vector_competitive_tasks (id, owner_id, draft) VALUES ($1, $2, $3)", [id, owner, JSON.stringify(draft)]);
  for (const input of options.inputs ?? []) {
    await pool.query("INSERT INTO vector_competitive_inputs (id, task_id, name, format, content, visibility) VALUES ($1,$2,$3,$4,$5,$6)",
      [randomUUID(), id, input.name, input.format, Buffer.from(input.content), input.visibility ?? "public"]);
  }
  const schema3 = options.schema === 3 || options.schema === 4;
  const { rows: stored } = await pool.query(`SELECT id, name, format, size_bytes AS "sizeBytes", digest AS sha256${schema3 ? ", visibility" : ""} FROM vector_competitive_inputs WHERE task_id = $1 ORDER BY name COLLATE "C"`, [id]);
  // As commitDraft does for schema 4: hidden inputs carry only a salted commitment; salts are written after the manifest.
  const salts = new Map<string, Buffer>();
  const inputs = stored.map(input => {
    if (options.schema !== 4 || input.visibility !== "hidden") return input;
    const salt = randomBytes(32);
    salts.set(input.id, salt);
    return { id: input.id, name: input.name, format: input.format, visibility: "hidden", commitment: hiddenCommitment(salt, Buffer.from(options.inputs!.find(item => item.name === input.name)!.content)) };
  });
  const { primaryReviewerId, backupReviewerId, reviewHours, challengeHours, participation: _participation, ...agreement } = draft as typeof draft & { participation?: unknown };
  const verification = schema3 ? buildCommitment(draft.criteria as Parameters<typeof buildCommitment>[0], inputs, sandboxProfile(),
    name => options.inputs?.find(item => item.name === name)?.content, (draft.deliverables ?? []) as Parameters<typeof buildCommitment>[4]) : undefined;
  const manifest = canonicalJson({ schemaVersion: options.schema === 4 ? 4 : schema3 ? 3 : 2, taskId: id, sponsorId: owner, ...agreement, inputs,
    selection: { ...agreement.selection, tieBreak: ["submission-time", "submission-id"] },
    review: { reviewHours, challengeHours, primaryReviewerId, backupReviewerId }, settlement: options.profile ?? fixtureProfile,
    ...(verification ? { verification: options.evaluator ? { ...verification, evaluator: options.evaluator } : verification } : {}),
    // Policies follow the profile's generation: @4 for a version 3 profile, the historical @2 otherwise.
    ...(options.policies === null ? {} : { policies: agreementPolicies(draft as Parameters<typeof agreementPolicies>[0], (options.profile ?? fixtureProfile) as { version: number; attestor?: string | null }) }) });
  await pool.query("INSERT INTO vector_competitive_manifests (task_id, content) VALUES ($1, $2)", [id, Buffer.from(manifest)]);
  for (const [inputId, salt] of salts) await pool.query("INSERT INTO vector_competitive_hidden_salts (input_id, salt) VALUES ($1, $2)", [inputId, salt]);
  if (options.unfunded) return { id, draft, manifestHash: sha256(manifest) };
  const wallets = { sponsor: wallet(`${id}:sponsor`), primary: wallet(`${id}:primary`), backup: wallet(`${id}:backup`), ...options.wallets };
  const reviewed = draft.primaryReviewerId !== null;
  await pool.query(`INSERT INTO vector_competitive_funding (task_id, sponsor, primary_wallet, backup_wallet, escrow_key) VALUES ($1,$2,$3,$4,$5)`,
    [id, wallets.sponsor.toLowerCase(), reviewed ? wallets.primary.toLowerCase() : null, reviewed ? wallets.backup.toLowerCase() : null,
      // The attestor checks the escrow key against the sponsor and the manifest, as the contract derives it.
      (options.profile as { version?: number } | undefined)?.version === 4 ? fundingKey(wallets.sponsor.toLowerCase() as `0x${string}`, sha256(manifest)) : keccak256(toHex(id))]);
  await pool.query("INSERT INTO vector_competitive_chain_observations (task_id, block_number, block_hash, status) VALUES ($1, 10, $2, 1)", [id, keccak256(toHex(`${id}:10`))]);
  return { id, draft, manifestHash: sha256(manifest) };
}

/** Adds a submission through the reservation trigger and queues its verification job. */
export async function seedSubmission(pool: pg.Pool, taskId: string, operator: string, files: { name: string; format: string; content: string }[]) {
  const address = wallet(`wallet:${operator}`);
  await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [operator, address]);
  const reservation = randomUUID();
  await pool.query(`INSERT INTO vector_competitive_reservations (id, task_id, operator_id, payout_address, expires_at)
    VALUES ($1,$2,$3,$4, least(clock_timestamp() + interval '1 hour', '2030-01-01T00:00:00Z'::timestamptz))`, [reservation, taskId, operator, address]);
  const sorted = [...files].sort((a, b) => a.name < b.name ? -1 : 1);
  const bundleHash = sha256(canonicalJson(sorted.map(file => ({ name: file.name, format: file.format, sha256: sha256(Buffer.from(file.content)) }))));
  const id = randomUUID();
  await pool.query("INSERT INTO vector_competitive_submissions (id, task_id, reservation_id, operator_id, bundle_hash) VALUES ($1,$2,$3,$4,$5)", [id, taskId, reservation, operator, bundleHash]);
  for (const file of sorted) await pool.query("INSERT INTO vector_competitive_artifacts (submission_id, name, format, content) VALUES ($1,$2,$3,$4)", [id, file.name, file.format, Buffer.from(file.content)]);
  await pool.query("INSERT INTO vector_competitive_jobs (submission_id) VALUES ($1)", [id]);
  return { id, bundleHash, payoutAddress: address };
}

export interface Person { id: string; session: string; credential: string; reviewer?: boolean }

/** Creates verified accounts with a session, a scoped external credential and optional reviewer grants. */
export async function seedPeople(people: Person[], scopes: string[] = ["tasks:read", "submissions:read", "submissions:write"]) {
  const { getPilotStore, sha256: hash } = await import("../../lib/pilot-server/store");
  const now = new Date().toISOString();
  await getPilotStore().mutate(state => {
    if (!state.users.some(user => user.id === "fixture-admin")) state.users.push({ id: "fixture-admin", email: "fixture-admin@example.test", name: "Admin", role: "admin",
      emailVerifiedAt: now, createdAt: now, passwordHash: `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}` });
    for (const person of people) {
      state.users.push({ id: person.id, email: `${person.id}@example.test`, name: person.id, role: "member", emailVerifiedAt: now, createdAt: now,
        passwordHash: `scrypt$16384$8$1$${"0".repeat(32)}$${"0".repeat(128)}` });
      state.sessions.push({ userId: person.id, tokenHash: hash(person.session), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
      state.marketplaceCredentials.push({ id: randomUUID(), userId: person.id, name: "fixture", tokenHash: hash(person.credential), prefix: person.credential.slice(0, 16),
        scopes: scopes as never, createdAt: now, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
      if (person.reviewer) state.reviewerGrants.push({ userId: person.id, grantedBy: "fixture-admin", grantedAt: now });
    }
  });
}

export function person(id: string, reviewer = false): Person {
  const random = () => Buffer.from(randomUUID() + randomUUID()).toString("base64url").slice(0, 43);
  return { id, session: random(), credential: `vec_ext_${random()}`, reviewer };
}

/** Records the reviewer's acceptance of an appointment (requires a linked wallet row). */
export async function appoint(pool: pg.Pool, taskId: string, reviewerId: string) {
  await pool.query("INSERT INTO vector_competitive_wallets (user_id, address) VALUES ($1, $2) ON CONFLICT DO NOTHING", [reviewerId, wallet(`wallet:${reviewerId}`)]);
  await pool.query("INSERT INTO vector_competitive_appointments (task_id, user_id) VALUES ($1, $2)", [taskId, reviewerId]);
}
