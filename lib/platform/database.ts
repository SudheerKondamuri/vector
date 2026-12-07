import { Pool } from "pg";

const globals = globalThis as typeof globalThis & { __vectorPilotPools?: Map<string, Pool> };
const pools = globals.__vectorPilotPools ??= new Map<string, Pool>();

/** One pool per connection string for the process (shared with hot-reloaded modules in development). */
export function poolFor(connectionString: string): Pool {
  const existing = pools.get(connectionString);
  if (existing) return existing;
  const pool = new Pool({
    connectionString,
    max: Number(process.env.VECTOR_DB_POOL_MAX || 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: "vector",
  });
  pools.set(connectionString, pool);
  return pool;
}

/** Whether this deployment stores data in PostgreSQL (explicitly, or by default in production outside the JSON E2E mode). */
export function postgresSelected(env: NodeJS.ProcessEnv = process.env) {
  const testJson = env.VECTOR_ALLOW_JSON_TEST_STORAGE === "true" && env.VECTOR_E2E_MODE === "true";
  return env.VECTOR_STORAGE === "postgres" || (env.NODE_ENV === "production" && !testJson);
}

/** Ends and forgets the pool for a connection string. */
export async function closePool(connectionString: string) {
  const pool = pools.get(connectionString);
  pools.delete(connectionString);
  await pool?.end();
}
