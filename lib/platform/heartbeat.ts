import type { Pool } from "pg";

/** A process tells that it is running, about every 15 seconds. /api/ready and the administration page look at the newest row of each kind. */
export async function beat(pool: Pool, process: string, version: string, about: { kind: "competitive" | "attestor" } & Record<string, unknown>) {
  await pool.query(`INSERT INTO vector_worker_heartbeats (worker_id, version, last_seen_at, capabilities) VALUES ($1, $2, clock_timestamp(), $3::jsonb)
    ON CONFLICT (worker_id) DO UPDATE SET version = EXCLUDED.version, last_seen_at = EXCLUDED.last_seen_at, capabilities = EXCLUDED.capabilities`,
  [process, version, JSON.stringify(about)]);
}
