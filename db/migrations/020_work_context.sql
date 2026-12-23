-- Work context: repository snapshots and large files attached to a task (lib/work). Small text inputs stay in
-- vector_competitive_inputs. Everything here is sealed with the committed manifest (schema 5).
CREATE TABLE vector_snapshots (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  object_sha256 text NOT NULL REFERENCES vector_objects (sha256),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  tree_digest text NOT NULL CHECK (tree_digest ~ '^[0-9a-f]{64}$'),
  file_count integer NOT NULL CHECK (file_count BETWEEN 1 AND 20000),
  content_bytes bigint NOT NULL CHECK (content_bytes >= 0),
  source jsonb NOT NULL CHECK (jsonb_typeof(source) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX vector_snapshot_owner ON vector_snapshots (owner_id, created_at DESC);
CREATE INDEX vector_snapshot_object ON vector_snapshots (object_sha256);

CREATE TABLE vector_snapshot_files (
  snapshot_id uuid NOT NULL REFERENCES vector_snapshots (id) ON DELETE CASCADE,
  path text COLLATE "C" NOT NULL,
  mode text NOT NULL CHECK (mode IN ('644', '755')),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  byte_offset bigint NOT NULL CHECK (byte_offset >= 512),
  PRIMARY KEY (snapshot_id, path)
);

CREATE TABLE vector_task_materials (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_tasks (id),
  kind text NOT NULL CHECK (kind IN ('repository', 'file')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
  snapshot_id uuid REFERENCES vector_snapshots (id),
  object_sha256 text REFERENCES vector_objects (sha256),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (task_id, name),
  CHECK ((kind = 'repository') = (snapshot_id IS NOT NULL) AND (kind = 'file') = (object_sha256 IS NOT NULL))
);
CREATE UNIQUE INDEX vector_task_repository ON vector_task_materials (task_id) WHERE kind = 'repository';
CREATE INDEX vector_material_object ON vector_task_materials (object_sha256) WHERE object_sha256 IS NOT NULL;
CREATE INDEX vector_material_snapshot ON vector_task_materials (snapshot_id) WHERE snapshot_id IS NOT NULL;

CREATE FUNCTION vector_material_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.task_id ELSE NEW.task_id END;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Replace a draft material by removing it and attaching another' USING ERRCODE = '23514';
  END IF;
  -- Changes the draft's revision and locks it, exactly like an input change.
  UPDATE vector_competitive_tasks SET revision = revision + 1 WHERE id = target AND state = 'draft';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Materials are sealed with the committed manifest' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND (SELECT count(*) FROM vector_task_materials WHERE task_id = target) >= 32 THEN
    RAISE EXCEPTION 'A task can have at most 32 materials' USING ERRCODE = '23514';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER material_guard BEFORE INSERT OR UPDATE OR DELETE ON vector_task_materials FOR EACH ROW EXECUTE FUNCTION vector_material_guard();
CREATE TRIGGER material_no_truncate BEFORE TRUNCATE ON vector_task_materials FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER snapshot_immutable BEFORE UPDATE ON vector_snapshots FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER snapshot_file_immutable BEFORE UPDATE ON vector_snapshot_files FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
