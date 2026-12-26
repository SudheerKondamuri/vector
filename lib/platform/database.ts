import type { Socket } from "node:net";
import { Pool, type Client } from "pg";
import { report } from "./report.ts";

const globals = globalThis as typeof globalThis & { __vectorPilotPools?: Map<string, Pool> };
const pools = globals.__vectorPilotPools ??= new Map<string, Pool>();

/** How long the database may stay silent while somebody waits for it. */
const patience = () => Math.max(1000, Number(process.env.VECTOR_DB_ANSWER_TIMEOUT_MS) || 30_000);

/** One pool per connection string for the process (shared with hot-reloaded modules in development). */
export function poolFor(connectionString: string): Pool {
  const existing = pools.get(connectionString);
  if (existing) return existing;
  const silence = patience();
  const pool = new Pool({
    connectionString,
    max: Number(process.env.VECTOR_DB_POOL_MAX || 10),
    // Unused connections are closed well before their silence would count as a database that does not answer.
    idleTimeoutMillis: Math.min(20_000, silence / 2),
    connectionTimeoutMillis: 5_000,
    application_name: "vector",
  });
  // A connection that breaks (the database restarts, the network drops) fails the query that uses it, and the pool replaces it.
  // Node ends the process on an error event without a listener, and with it whatever else the process was doing.
  pool.on("error", error => { report("database connection", error); });
  pool.on("connect", client => {
    client.on("error", () => undefined);
    // A database that hangs, or a network that drops packets, closes nothing. Requests would wait for a quarter of an hour.
    const stream = (client as Client).connection.stream as Socket;
    stream.setTimeout(silence, () => { stream.destroy(new Error(`The database did not answer within ${silence / 1000} seconds.`)); });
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
