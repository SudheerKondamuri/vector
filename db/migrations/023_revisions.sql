-- Revisions: an entry (one account, one slot) can hold several numbered submissions if the agreement allows it. Every one
-- is kept with its own files, evidence and time. The latest is the entry; the others can no longer be selected.
ALTER TABLE vector_competitive_submissions ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 10);
ALTER TABLE vector_competitive_submissions DROP CONSTRAINT vector_competitive_submissions_reservation_id_key;
ALTER TABLE vector_competitive_submissions DROP CONSTRAINT vector_competitive_submissions_task_id_operator_id_key;
ALTER TABLE vector_competitive_submissions ADD UNIQUE (reservation_id, revision);
ALTER TABLE vector_competitive_submissions ADD UNIQUE (task_id, operator_id, revision);

CREATE VIEW vector_competitive_entries AS SELECT s.* FROM vector_competitive_submissions s
  WHERE NOT EXISTS (SELECT FROM vector_competitive_submissions n WHERE n.reservation_id = s.reservation_id AND n.revision > s.revision);

CREATE OR REPLACE FUNCTION vector_competitive_before_submission() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  brief jsonb;
BEGIN
  SELECT draft INTO brief FROM vector_competitive_tasks WHERE id = NEW.task_id AND state = 'committed' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Competition has closed' USING ERRCODE = '23514'; END IF;
  IF NEW.revision = 1 THEN
    UPDATE vector_competitive_reservations SET state = 'consumed', closed_at = clock_timestamp()
      WHERE id = NEW.reservation_id AND operator_id = NEW.operator_id AND task_id = NEW.task_id
        AND state = 'active' AND expires_at > clock_timestamp();
    IF NOT FOUND THEN RAISE EXCEPTION 'No valid slot to consume' USING ERRCODE = '23514'; END IF;
  ELSIF NEW.revision > coalesce((brief->'participation'->>'maxRevisions')::integer, 1)
    OR (brief->>'submissionDeadline')::timestamptz <= clock_timestamp()
    OR NOT EXISTS (SELECT FROM vector_competitive_entries WHERE reservation_id = NEW.reservation_id AND operator_id = NEW.operator_id
      AND task_id = NEW.task_id AND revision = NEW.revision - 1) THEN
    RAISE EXCEPTION 'The agreement does not allow this revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- What the sponsor asks a participant to change. One per submission, kept with it.
CREATE TABLE vector_change_requests (
  submission_id uuid PRIMARY KEY REFERENCES vector_competitive_submissions (id),
  actor_id text NOT NULL,
  message text NOT NULL CHECK (length(message) BETWEEN 12 AND 4000),
  criteria text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER change_request_immutable BEFORE UPDATE OR DELETE ON vector_change_requests
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
