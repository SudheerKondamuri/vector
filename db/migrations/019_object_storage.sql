-- Artifact bytes live in an object store (lib/storage). PostgreSQL records each stored object, who uploaded it and,
-- in later tables, what refers to it. An object with no reference is removed by the storage sweep.
CREATE TABLE vector_objects (
  sha256 text PRIMARY KEY CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE vector_uploads (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'complete', 'rejected')),
  received bigint NOT NULL DEFAULT 0 CHECK (received BETWEEN 0 AND size_bytes),
  -- The driver's staging handle and the parts accepted so far, in order: [{"index":0,"tag":"…"}].
  handle text NOT NULL,
  parts jsonb NOT NULL DEFAULT '[]',
  -- One request at a time may write or complete an upload. The claim expires so a crashed request cannot block it.
  claim uuid,
  claimed_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  -- The staging area was removed (after completion, rejection or expiry).
  swept_at timestamptz,
  CHECK ((claim IS NULL) = (claimed_until IS NULL)),
  CHECK (state <> 'complete' OR received = size_bytes)
);
CREATE INDEX vector_upload_owner ON vector_uploads (owner_id, state, created_at DESC);
CREATE INDEX vector_upload_unswept ON vector_uploads (expires_at) WHERE swept_at IS NULL;

CREATE FUNCTION vector_upload_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.owner_id, NEW.size_bytes, NEW.sha256, NEW.handle, NEW.created_at) IS DISTINCT FROM (OLD.id, OLD.owner_id, OLD.size_bytes, OLD.sha256, OLD.handle, OLD.created_at)
     OR (OLD.state <> 'open' AND (NEW.state, NEW.received, NEW.parts) IS DISTINCT FROM (OLD.state, OLD.received, OLD.parts))
     OR NEW.received < OLD.received THEN
    RAISE EXCEPTION 'An upload keeps its identity and only moves forward' USING ERRCODE = '23514';
  END IF;
  IF NEW.state = 'complete' AND OLD.state = 'open' AND NOT EXISTS (SELECT FROM vector_objects WHERE sha256 = NEW.sha256 AND size_bytes = NEW.size_bytes) THEN
    RAISE EXCEPTION 'A complete upload needs its stored object' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER upload_guard BEFORE UPDATE ON vector_uploads FOR EACH ROW EXECUTE FUNCTION vector_upload_guard();
CREATE TRIGGER object_immutable BEFORE UPDATE ON vector_objects FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
