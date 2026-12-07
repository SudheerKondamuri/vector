-- Durable verification lifecycle: bounded automatic retry rounds, authorized manual retries, crash recovery,
-- immutable attempt history and explicit unresolved/escalated states. Existing rows are upgraded in place;
-- no evidence is rewritten or removed.

ALTER TABLE vector_competitive_jobs DROP CONSTRAINT vector_competitive_jobs_status_check;
ALTER TABLE vector_competitive_jobs DROP CONSTRAINT vector_competitive_jobs_attempt_check;
ALTER TABLE vector_competitive_jobs
  ADD COLUMN round integer NOT NULL DEFAULT 1,
  ADD COLUMN round_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN lease_id uuid,
  ADD COLUMN worker_id text,
  ADD COLUMN started_at timestamptz,
  ADD COLUMN last_error text,
  ADD COLUMN unresolved_at timestamptz,
  ADD COLUMN escalated_at timestamptz;
UPDATE vector_competitive_jobs SET round_attempts = least(attempt, 3), unresolved_at = clock_timestamp(), status = 'unresolved',
  last_error = 'legacy-exhausted' WHERE status = 'error';
UPDATE vector_competitive_jobs SET round_attempts = least(attempt, 3) WHERE status <> 'unresolved';
UPDATE vector_competitive_jobs SET lease_id = gen_random_uuid(), worker_id = 'legacy', started_at = lease_until - interval '45 seconds'
  WHERE status = 'running';
ALTER TABLE vector_competitive_jobs
  ADD CONSTRAINT vector_competitive_jobs_status_check CHECK (status IN ('queued', 'running', 'complete', 'unresolved')),
  ADD CONSTRAINT vector_competitive_jobs_attempt_check CHECK (attempt BETWEEN 0 AND 12),
  ADD CONSTRAINT vector_competitive_jobs_round_check CHECK (round BETWEEN 1 AND 4),
  ADD CONSTRAINT vector_competitive_jobs_round_attempts_check CHECK (round_attempts BETWEEN 0 AND 3),
  ADD CONSTRAINT vector_competitive_jobs_lease_check CHECK ((status = 'running') = (lease_id IS NOT NULL AND worker_id IS NOT NULL AND started_at IS NOT NULL)),
  ADD CONSTRAINT vector_competitive_jobs_unresolved_check CHECK ((status = 'unresolved') = (unresolved_at IS NOT NULL)),
  ADD CONSTRAINT vector_competitive_jobs_escalation_check CHECK (escalated_at IS NULL OR status = 'unresolved'),
  ADD CONSTRAINT vector_competitive_jobs_error_check CHECK (last_error IS NULL OR length(last_error) <= 2000);
CREATE INDEX competitive_jobs_ready ON vector_competitive_jobs (available_at, submission_id) WHERE status IN ('queued', 'running');

ALTER TABLE vector_competitive_evidence DROP CONSTRAINT vector_competitive_evidence_attempt_check;
ALTER TABLE vector_competitive_evidence ADD CONSTRAINT vector_competitive_evidence_attempt_check CHECK (attempt BETWEEN 1 AND 12);

CREATE TABLE vector_competitive_verification_attempts (
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 12),
  round integer NOT NULL CHECK (round BETWEEN 1 AND 4),
  worker_id text NOT NULL CHECK (length(worker_id) BETWEEN 1 AND 200),
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL CHECK (outcome IN ('evaluated', 'execution-error', 'interrupted')),
  error_code text CHECK (error_code ~ '^[a-z][a-z-]{2,60}$'),
  diagnostic text CHECK (length(diagnostic) <= 2000),
  evidence_digest text CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (submission_id, attempt),
  CHECK ((outcome = 'evaluated') = (error_code IS NULL)),
  CHECK ((outcome = 'interrupted') = (evidence_digest IS NULL))
);
-- Historic evidence predates attempt records; reconstruct them from the immutable receipts.
INSERT INTO vector_competitive_verification_attempts (submission_id, attempt, round, worker_id, started_at, finished_at, outcome, error_code, diagnostic, evidence_digest)
SELECT submission_id, attempt, 1, 'legacy', created_at, created_at,
  CASE WHEN convert_from(content, 'UTF8')::jsonb->>'status' = 'evaluated' THEN 'evaluated' ELSE 'execution-error' END,
  CASE WHEN convert_from(content, 'UTF8')::jsonb->>'status' = 'evaluated' THEN NULL ELSE 'legacy-execution-error' END,
  CASE WHEN convert_from(content, 'UTF8')::jsonb->>'status' = 'evaluated' THEN NULL ELSE 'Recorded before attempt diagnostics existed.' END,
  digest
FROM vector_competitive_evidence;

CREATE TABLE vector_competitive_retry_requests (
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  round integer NOT NULL CHECK (round BETWEEN 2 AND 4),
  actor_id text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (submission_id, round)
);

CREATE TABLE vector_competitive_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recipient_id text NOT NULL CHECK (length(recipient_id) BETWEEN 1 AND 200),
  task_id uuid NOT NULL REFERENCES vector_competitive_tasks(id),
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z-]{2,60}$'),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 200),
  detail jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(detail) = 'object' AND octet_length(detail::text) <= 4096),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  UNIQUE (recipient_id, task_id, kind, subject)
);
CREATE INDEX competitive_notifications_inbox ON vector_competitive_notifications (recipient_id, created_at DESC, id DESC);

CREATE FUNCTION vector_competitive_notification_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.recipient_id <> OLD.recipient_id OR NEW.task_id <> OLD.task_id OR NEW.kind <> OLD.kind
    OR NEW.subject <> OLD.subject OR NEW.detail <> OLD.detail OR NEW.created_at <> OLD.created_at
    OR OLD.read_at IS NOT NULL OR NEW.read_at IS NULL THEN
    RAISE EXCEPTION 'Notifications can only be marked read once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER competitive_notification_guard BEFORE UPDATE ON vector_competitive_notifications
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_notification_guard();

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['verification_attempts', 'retry_requests'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write()', 'vector_competitive_' || table_name);
    EXECUTE format('CREATE TRIGGER immutable_history BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write()', 'vector_competitive_' || table_name);
  END LOOP;
END;
$$;
