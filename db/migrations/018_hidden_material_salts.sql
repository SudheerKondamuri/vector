-- Manifest schema 4 commits hidden evaluation material by HMAC-SHA256 under a per-input 32-byte salt instead of its
-- plain SHA-256 and size, so participants cannot recover a small or predictable hidden file by hashing guesses.
-- The salt is written once, in the commitment transaction, and never changes; only the sponsor and the appointed
-- reviewers receive it (in their replay bundles). Schema 3 agreements have no salt rows and keep their plain hashes.
CREATE TABLE vector_competitive_hidden_salts (
  input_id uuid PRIMARY KEY REFERENCES vector_competitive_inputs (id),
  salt bytea NOT NULL CHECK (octet_length(salt) = 32),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION vector_competitive_before_hidden_salt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Only a hidden input of a task whose manifest is sealed may receive a salt (the commitment transaction).
  IF NOT EXISTS (SELECT 1 FROM vector_competitive_inputs i JOIN vector_competitive_manifests m ON m.task_id = i.task_id
                 WHERE i.id = NEW.input_id AND i.visibility = 'hidden') THEN
    RAISE EXCEPTION 'a salt belongs to a hidden input of a committed agreement' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER competitive_hidden_salt_guard BEFORE INSERT ON vector_competitive_hidden_salts
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_before_hidden_salt();
CREATE TRIGGER competitive_hidden_salt_immutable BEFORE UPDATE OR DELETE ON vector_competitive_hidden_salts
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER immutable_history BEFORE TRUNCATE ON vector_competitive_hidden_salts
  FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
