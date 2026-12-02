import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { poolFor } from "../pilot-server/store.ts";
import { canonicalJson } from "../vector/canonical.ts";
import type { EvaluationInput } from "./evaluation.ts";

type Claim = { submission_id: string; attempt: number; exhausted: boolean; lease: string };
const limitations = ["Only committed deterministic format or measurement checks ran.", "No uploaded code ran. These results do not establish quality or correctness beyond the listed criteria."];

function verify(input: EvaluationInput) {
  return new Promise<unknown[]>((succeed, reject) => {
    // This adapter only parses bounded data. It does not run executable work or accept a command from a task.
    const child = execFile(process.execPath, ["--max-old-space-size=96", resolve("worker/competitive-evaluate.ts")], {
      env: { NODE_ENV: "production" }, timeout: 5000, maxBuffer: 128 * 1024, killSignal: "SIGKILL",
    }, (error, stdout) => {
      if (error) { reject(error); return; }
      try {
        const output = JSON.parse(stdout);
        if (!Array.isArray(output) || output.length !== input.criteria.length) throw new Error("Invalid verifier response.");
        succeed(output);
      } catch (cause) { reject(cause); }
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(JSON.stringify(input));
  });
}

export async function runCompetitiveJob(database = process.env.DATABASE_URL) {
  if (!database) return false;
  const pool = poolFor(database);
  const { rows: [claim] } = await pool.query<Claim>(`WITH next AS (
    SELECT submission_id, attempt = 3 AS exhausted FROM vector_competitive_jobs
    WHERE (status = 'queued' AND available_at <= clock_timestamp()) OR (status = 'running' AND lease_until <= clock_timestamp())
    ORDER BY available_at, submission_id LIMIT 1 FOR UPDATE SKIP LOCKED
  ) UPDATE vector_competitive_jobs job SET status = 'running', attempt = least(job.attempt + 1, 3), lease_until = clock_timestamp() + interval '45 seconds'
    FROM next WHERE job.submission_id = next.submission_id RETURNING job.submission_id, job.attempt, next.exhausted, job.lease_until::text AS lease`);
  if (!claim) return false;
  const { submission_id: id, attempt, exhausted } = claim;
  const { rows: [submission] } = await pool.query<{ manifestHash: string; bundleHash: string; criteria: EvaluationInput["criteria"] }>(`SELECT m.digest AS "manifestHash", s.bundle_hash AS "bundleHash",
    t.draft->'criteria' AS criteria FROM vector_competitive_submissions s JOIN vector_competitive_tasks t ON t.id = s.task_id
    JOIN vector_competitive_manifests m ON m.task_id = s.task_id WHERE s.id = $1`, [id]);
  const { rows: artifacts } = await pool.query<EvaluationInput["artifacts"][number]>(`SELECT name, format, digest AS sha256,
    replace(encode(content, 'base64'), E'\\n', '') AS base64 FROM vector_competitive_artifacts WHERE submission_id = $1 ORDER BY name COLLATE "C"`, [id]);
  let status = "evaluated";
  let results: unknown[];
  let logs: string[] = [];
  try {
    if (exhausted) throw new Error("Exhausted verification lease.");
    results = await verify({ criteria: submission.criteria, artifacts });
  } catch {
    status = "execution-error";
    logs = ["The isolated verifier did not return a valid result within its runtime bounds."];
    results = submission.criteria.map(item => ({ criterion: item.id, method: item.method, status: "execution-error" }));
  }
  const { bundleHash, manifestHash } = submission;
  const receipt = Buffer.from(canonicalJson({ version: 1, submissionId: id, attempt, status, bundleHash, manifestHash, results, logs, limitations,
    environment: { runtime: process.version, adapter: "vector-static-verifier@1", boundary: "bounded isolated Node process" },
    replay: "node cli/vector.ts evidence replay-competitive BUNDLE.json --expected-root SHA256" }));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const final = status === "evaluated" ? "complete" : attempt === 3 ? "error" : "queued";
    const result = await client.query(`UPDATE vector_competitive_jobs SET status = $3, lease_until = NULL,
      available_at = clock_timestamp() + interval '2 seconds' WHERE submission_id = $1 AND attempt = $2
      AND status = 'running' AND lease_until > clock_timestamp() AND lease_until = $4`, [id, attempt, final, claim.lease]);
    if (result.rowCount) await client.query("INSERT INTO vector_competitive_evidence (submission_id, attempt, content) VALUES ($1,$2,$3)", [id, attempt, receipt]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  return true;
}

