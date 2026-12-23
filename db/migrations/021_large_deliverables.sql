-- Deliverables stored as objects: change sets against the task's repository, and files of any type (lib/work/deliver.ts).
ALTER TABLE vector_competitive_artifacts DROP CONSTRAINT vector_competitive_artifacts_format_check;
ALTER TABLE vector_competitive_artifacts ADD CONSTRAINT vector_competitive_artifacts_format_check
  CHECK (format IN ('json', 'unified-diff', 'text', 'markdown', 'csv', 'change-set', 'file'));
ALTER TABLE vector_competitive_artifacts ALTER COLUMN content DROP NOT NULL;
ALTER TABLE vector_competitive_artifacts
  ADD COLUMN object_sha256 text REFERENCES vector_objects (sha256),
  ADD COLUMN object_bytes bigint CHECK (object_bytes > 0),
  -- For a change set: the index of its archive, and what it does to the base tree.
  ADD COLUMN snapshot_id uuid REFERENCES vector_snapshots (id),
  ADD COLUMN change jsonb,
  -- Where the participant says the work came from (a pull request or commit). A claim, disclosed as one.
  ADD COLUMN source jsonb;
-- The digest that the bundle hash uses is always the SHA-256 of the delivered bytes, wherever they are kept.
ALTER TABLE vector_competitive_artifacts DROP COLUMN digest;
ALTER TABLE vector_competitive_artifacts ADD COLUMN digest text GENERATED ALWAYS AS (coalesce(object_sha256, encode(sha256(content), 'hex'))) STORED;
ALTER TABLE vector_competitive_artifacts ADD CONSTRAINT vector_artifact_storage CHECK (
  (format IN ('change-set', 'file')) = (object_sha256 IS NOT NULL) AND (object_sha256 IS NULL) = (content IS NOT NULL)
  AND (object_sha256 IS NULL) = (object_bytes IS NULL) AND (format = 'change-set') = (snapshot_id IS NOT NULL AND change IS NOT NULL));
CREATE INDEX vector_artifact_object ON vector_competitive_artifacts (object_sha256) WHERE object_sha256 IS NOT NULL;
CREATE INDEX vector_artifact_snapshot ON vector_competitive_artifacts (snapshot_id) WHERE snapshot_id IS NOT NULL;
