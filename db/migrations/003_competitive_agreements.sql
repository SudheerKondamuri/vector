CREATE TABLE vector_competitive_tasks (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  draft jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'committed', 'abandoned')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vector_competitive_task_owner ON vector_competitive_tasks (owner_id, created_at DESC, id);

CREATE TABLE vector_competitive_inputs (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_tasks (id),
  name text NOT NULL CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  format text NOT NULL CHECK (format IN ('json', 'unified-diff')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 1048576),
  size_bytes integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  digest text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  UNIQUE (task_id, name)
);

CREATE TABLE vector_competitive_manifests (
  task_id uuid PRIMARY KEY REFERENCES vector_competitive_tasks (id),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 262144),
  digest text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED,
  committed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vector_competitive_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_tasks (id),
  actor_id text NOT NULL,
  action text NOT NULL CHECK (action IN ('draft', 'committed', 'abandoned')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION vector_competitive_task_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'draft' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'Competitive tasks start as drafts' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id <> OLD.id OR NEW.owner_id <> OLD.owner_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'Competitive task identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'draft' AND NEW.state = 'draft' AND NEW.revision = OLD.revision + 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.draft = OLD.draft AND NEW.revision = OLD.revision AND
     ((OLD.state = 'draft' AND NEW.state = 'committed' AND EXISTS (
       SELECT FROM vector_competitive_manifests WHERE task_id = OLD.id
     )) OR (OLD.state = 'committed' AND NEW.state = 'abandoned')) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Illegal competitive task transition or modification' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER competitive_task_guard BEFORE INSERT OR UPDATE ON vector_competitive_tasks
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_task_guard();

CREATE FUNCTION vector_competitive_task_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.state <> OLD.state THEN
    INSERT INTO vector_competitive_audit (task_id, actor_id, action) VALUES (NEW.id, NEW.owner_id, NEW.state);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER competitive_task_audit AFTER INSERT OR UPDATE ON vector_competitive_tasks
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_task_audit();

CREATE FUNCTION vector_competitive_input_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  available_bytes bigint;
  input_count bigint;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Replace draft attachments by removing and uploading them' USING ERRCODE = '23514';
  END IF;
  target := CASE WHEN TG_OP = 'DELETE' THEN OLD.task_id ELSE NEW.task_id END;
  UPDATE vector_competitive_tasks SET revision = revision + 1 WHERE id = target AND state = 'draft';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inputs are sealed with the committed manifest' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT 4194304 - coalesce(sum(size_bytes), 0), count(*) INTO available_bytes, input_count
      FROM vector_competitive_inputs WHERE task_id = target;
    IF input_count >= 16 OR octet_length(NEW.content) > available_bytes THEN
      RAISE EXCEPTION 'Competitive task attachment quota exceeded' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER competitive_input_guard BEFORE INSERT OR UPDATE OR DELETE ON vector_competitive_inputs
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_input_guard();

CREATE FUNCTION vector_competitive_seal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE vector_competitive_tasks SET state = 'committed' WHERE id = NEW.task_id AND state = 'draft';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only a draft may be committed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER competitive_manifest_seal AFTER INSERT ON vector_competitive_manifests
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_seal();

CREATE FUNCTION vector_competitive_forbid_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Competitive history cannot be changed or removed' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER competitive_task_no_delete BEFORE DELETE ON vector_competitive_tasks
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_manifest_immutable BEFORE UPDATE OR DELETE ON vector_competitive_manifests
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_audit_immutable BEFORE UPDATE OR DELETE ON vector_competitive_audit
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_task_no_truncate BEFORE TRUNCATE ON vector_competitive_tasks
  FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_input_no_truncate BEFORE TRUNCATE ON vector_competitive_inputs
  FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_manifest_no_truncate BEFORE TRUNCATE ON vector_competitive_manifests
  FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_audit_no_truncate BEFORE TRUNCATE ON vector_competitive_audit
  FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
