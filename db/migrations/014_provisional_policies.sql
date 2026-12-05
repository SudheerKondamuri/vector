-- Provisional MVP policies (owner-approved 2026-12-05). Both tables are append-only history.
--
-- Settlement authorizations (policy reviewer-signature@1): an active reviewer's verified EIP-712 signature of the frozen
-- resolution. Recording it separates authorization from execution: any party to the task can then broadcast it. The
-- authorization is valid only until the signer's stage ends on-chain (`valid_until`, chain seconds), so each stage
-- records at most one.
CREATE TABLE vector_competitive_settlement_authorizations (
  task_id uuid NOT NULL REFERENCES vector_competitive_resolutions(task_id),
  stage text NOT NULL CHECK (stage IN ('primary', 'backup')),
  reviewer_id text NOT NULL CHECK (length(reviewer_id) BETWEEN 1 AND 200),
  signer text NOT NULL CHECK (signer ~ '^0x[0-9a-f]{40}$'),
  resolution_digest text NOT NULL CHECK (resolution_digest ~ '^[0-9a-f]{64}$'),
  signature text NOT NULL CHECK (signature ~ '^0x[0-9a-f]{130}$'),
  valid_until bigint NOT NULL CHECK (valid_until > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, stage)
);

-- Verification corrections (policy reviewer-evidence-correction@1): an independent reviewer invalidates a submission's
-- current automated receipt and re-runs verification of the same bytes (re-execute), or declares verification
-- unrecoverable, which leaves it explicitly unresolved. Receipts are never modified; the correction names the receipt it
-- invalidates. The per-submission limit is set by the committed policy; the check below is only an outer bound.
CREATE TABLE vector_competitive_corrections (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_manifests(task_id),
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions(id),
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 10),
  evidence_digest text CHECK (evidence_digest ~ '^[0-9a-f]{64}$'),
  disposition text NOT NULL CHECK (disposition IN ('re-execute', 'unrecoverable')),
  basis text NOT NULL CHECK (basis ~ '^[a-z][a-z-]{2,60}$'),
  reason text NOT NULL CHECK (length(reason) BETWEEN 12 AND 2000),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 200),
  dispute_id uuid REFERENCES vector_competitive_disputes(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (submission_id, sequence),
  UNIQUE NULLS NOT DISTINCT (submission_id, evidence_digest)
);
CREATE INDEX competitive_corrections_task ON vector_competitive_corrections (task_id, created_at);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['settlement_authorizations', 'corrections'] LOOP
    EXECUTE format('CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write()', 'vector_competitive_' || table_name);
    EXECUTE format('CREATE TRIGGER immutable_history BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write()', 'vector_competitive_' || table_name);
  END LOOP;
END;
$$;
