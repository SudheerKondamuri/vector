-- Setup checks: before an agreement is committed, the worker runs the draft's own checks on the original repository and
-- tries its scorers on their examples (lib/work/setup.ts).
CREATE TABLE vector_setup_checks (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_tasks (id),
  -- Digest of everything that can change the result. A check counts only for exactly this configuration.
  configuration text NOT NULL CHECK (configuration ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'superseded')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  lease_id uuid,
  lease_until timestamptz,
  results jsonb CHECK (jsonb_typeof(results) = 'array'),
  logs jsonb CHECK (jsonb_typeof(logs) = 'array'),
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  -- A superseded check keeps its lease until the worker has ended its sandbox.
  CHECK (CASE status WHEN 'running' THEN lease_id IS NOT NULL WHEN 'superseded' THEN true ELSE lease_id IS NULL END),
  CHECK ((status = 'done') = (results IS NOT NULL AND logs IS NOT NULL AND finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX vector_setup_check_active ON vector_setup_checks (task_id) WHERE status IN ('queued', 'running');
CREATE INDEX vector_setup_check_history ON vector_setup_checks (task_id, requested_at DESC);
