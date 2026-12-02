CREATE TABLE vector_competitive_nominations (
  task_id uuid PRIMARY KEY REFERENCES vector_competitive_manifests(task_id),
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  actor_id text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE vector_competitive_disputes (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_manifests(task_id),
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  actor_id text NOT NULL,
  criterion text,
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE NULLS NOT DISTINCT (submission_id, criterion)
);

CREATE TABLE vector_competitive_counterarguments (
  dispute_id uuid PRIMARY KEY REFERENCES vector_competitive_disputes(id),
  actor_id text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE vector_competitive_rulings (
  dispute_id uuid PRIMARY KEY REFERENCES vector_competitive_disputes(id),
  actor_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('upheld', 'dismissed')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE vector_competitive_reviewer_assessments (
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  criterion text NOT NULL,
  actor_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('passed', 'failed')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (submission_id, criterion)
);

CREATE TABLE vector_competitive_provisional (
  task_id uuid PRIMARY KEY REFERENCES vector_competitive_manifests(task_id),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304),
  digest text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE vector_competitive_resolutions (
  task_id uuid PRIMARY KEY REFERENCES vector_competitive_manifests(task_id),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 4194304),
  digest text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['nominations','disputes','counterarguments','rulings','reviewer_assessments','provisional','resolutions'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write()', 'vector_competitive_' || table_name);
    EXECUTE format('CREATE TRIGGER immutable_history BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write()', 'vector_competitive_' || table_name);
  END LOOP;
END;
$$;
