-- Manifest schema 3: hidden evaluation material and restricted verification diagnostics.
--
-- Hidden inputs are committed like public ones (name, format, SHA-256, size in the manifest; bytes sealed by the
-- existing input guard), but participants can never download them. Only evaluation material may be hidden:
-- the application checks the role of each hidden input when the agreement is committed.
ALTER TABLE vector_competitive_inputs
  ADD COLUMN visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'hidden'));

-- Full diagnostics of criteria that used hidden material (failure names, adapter details, logs). The receipt that
-- participants may read carries only counts and binds this record by digest; sponsors and reviewers read it here.
CREATE TABLE vector_competitive_restricted_evidence (
  submission_id uuid NOT NULL,
  attempt integer NOT NULL,
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 262144),
  digest text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (submission_id, attempt),
  FOREIGN KEY (submission_id, attempt) REFERENCES vector_competitive_evidence (submission_id, attempt)
);

CREATE TRIGGER competitive_restricted_evidence_immutable BEFORE UPDATE OR DELETE ON vector_competitive_restricted_evidence
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_restricted_evidence_no_truncate BEFORE TRUNCATE ON vector_competitive_restricted_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
