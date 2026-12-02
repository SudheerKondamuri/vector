ALTER TABLE vector_competitive_inputs DROP CONSTRAINT vector_competitive_inputs_format_check;
ALTER TABLE vector_competitive_inputs ADD CHECK (format IN ('json', 'unified-diff', 'text', 'markdown', 'csv'));

CREATE TABLE vector_competitive_submissions (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_manifests(task_id),
  reservation_id uuid NOT NULL UNIQUE REFERENCES vector_competitive_reservations(id),
  operator_id text NOT NULL,
  bundle_hash text NOT NULL CHECK (bundle_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (task_id, operator_id)
);
CREATE INDEX competitive_submissions_task ON vector_competitive_submissions(task_id, created_at, id);

CREATE TABLE vector_competitive_artifacts (
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  format text NOT NULL CHECK (format IN ('json', 'unified-diff', 'text', 'markdown', 'csv')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 1048576),
  digest text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  PRIMARY KEY (submission_id, name)
);

CREATE TABLE vector_competitive_jobs (
  submission_id uuid PRIMARY KEY REFERENCES vector_competitive_submissions(id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'complete', 'error')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3),
  lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'running') = (lease_until IS NOT NULL))
);

CREATE TABLE vector_competitive_evidence (
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 262144),
  digest text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (submission_id, attempt)
);

CREATE TABLE vector_competitive_assessments (
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  criterion text NOT NULL,
  actor_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('passed', 'failed')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (submission_id, criterion)
);

CREATE FUNCTION vector_competitive_before_submission() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM FROM vector_competitive_tasks WHERE id = NEW.task_id AND state = 'committed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Competition has closed' USING ERRCODE = '23514'; END IF;
  UPDATE vector_competitive_reservations SET state = 'consumed', closed_at = clock_timestamp()
    WHERE id = NEW.reservation_id AND operator_id = NEW.operator_id AND task_id = NEW.task_id
      AND state = 'active' AND expires_at > clock_timestamp();
  IF NOT FOUND THEN RAISE EXCEPTION 'No valid slot to consume' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER competitive_consume_slot BEFORE INSERT ON vector_competitive_submissions
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_before_submission();
CREATE TRIGGER competitive_submission_immutable BEFORE UPDATE OR DELETE ON vector_competitive_submissions
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_artifact_immutable BEFORE UPDATE OR DELETE ON vector_competitive_artifacts
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_evidence_immutable BEFORE UPDATE OR DELETE ON vector_competitive_evidence
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_assessment_immutable BEFORE UPDATE OR DELETE ON vector_competitive_assessments
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
