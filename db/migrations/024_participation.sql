-- Ways to take part (draft.participation.mode): 'open' (default, several at once), 'claim' (whoever comes first, one at a time)
-- and 'assigned' (the sponsor chooses from proposals, one at a time). A reservation can be extended up to a committed total.

CREATE TABLE vector_proposals (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_funding (task_id),
  operator_id text NOT NULL REFERENCES vector_competitive_wallets (user_id),
  message text NOT NULL CHECK (length(message) BETWEEN 20 AND 4000),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'withdrawn', 'declined', 'accepted')),
  reply text CHECK (length(reply) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  CHECK ((state = 'open') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX proposal_open ON vector_proposals (task_id, operator_id) WHERE state = 'open';
CREATE INDEX proposal_operator ON vector_proposals (operator_id, created_at DESC);

CREATE FUNCTION vector_proposal_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  brief jsonb;
  sponsor_id text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.state <> 'open' OR NEW.state = 'open' OR (to_jsonb(NEW) - 'state' - 'closed_at' - 'reply') <> (to_jsonb(OLD) - 'state' - 'closed_at' - 'reply') THEN
      RAISE EXCEPTION 'A decided proposal cannot change' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT draft, owner_id INTO brief, sponsor_id FROM vector_competitive_tasks WHERE id = NEW.task_id AND state = 'committed' FOR UPDATE;
  IF NOT FOUND OR NEW.state <> 'open' OR brief->'participation'->>'mode' IS DISTINCT FROM 'assigned'
    OR NEW.operator_id IN (sponsor_id, brief->>'primaryReviewerId', brief->>'backupReviewerId')
    OR (brief->>'submissionDeadline')::timestamptz <= clock_timestamp() THEN
    RAISE EXCEPTION 'This task does not take this proposal' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER proposal_guard BEFORE INSERT OR UPDATE ON vector_proposals FOR EACH ROW EXECUTE FUNCTION vector_proposal_guard();
CREATE TRIGGER proposal_immutable BEFORE DELETE ON vector_proposals FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();

ALTER TABLE vector_competitive_reservations ADD COLUMN proposal_id uuid UNIQUE REFERENCES vector_proposals (id);

-- With one participant at a time, work that failed must not keep everybody else out. A failed entry lets go when no submission
-- is left, or one reservation length after its first failed result. That time starts when its checks are done, because only then
-- can it be replaced, and a later result never extends it: only a new submission takes the task back. Work that is being checked,
-- or that nobody could check, keeps its place. Commitment requires reservationMinutes for these modes.
CREATE FUNCTION vector_competitive_entry_lapsed(entry_reservation uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT coalesce(bool_or(s.revision >= coalesce((t.draft->'participation'->>'maxRevisions')::integer, 1)
      OR greatest(failure.at, evidence.created_at) + make_interval(mins => (t.draft->'participation'->>'reservationMinutes')::integer) <= clock_timestamp()), false)
  FROM vector_competitive_entries s
  JOIN vector_competitive_tasks t ON t.id = s.task_id
  JOIN vector_competitive_jobs j ON j.submission_id = s.id AND j.status = 'complete'
  LEFT JOIN LATERAL (SELECT e.created_at, convert_from(e.content, 'UTF8')::jsonb->'results' AS results
    FROM vector_competitive_evidence e WHERE e.submission_id = s.id ORDER BY e.attempt DESC LIMIT 1) evidence ON true
  CROSS JOIN LATERAL (SELECT min(coalesce(a.created_at, evidence.created_at)) AS at
    FROM jsonb_array_elements(t.draft->'criteria') c
    LEFT JOIN vector_competitive_assessments a ON a.submission_id = s.id AND a.criterion = c->>'id'
    WHERE coalesce(a.outcome, (SELECT r->>'status' FROM jsonb_array_elements(evidence.results) r WHERE r->>'criterion' = c->>'id')) = 'failed') failure
  WHERE s.reservation_id = entry_reservation AND failure.at IS NOT NULL
$$;

-- Whether a reservation keeps its slot: the only definition, used by every count and by the guard below.
CREATE FUNCTION vector_competitive_holds_slot(held vector_competitive_reservations, participation jsonb) RETURNS boolean LANGUAGE sql AS $$
  SELECT CASE held.state WHEN 'active' THEN held.expires_at > clock_timestamp()
    WHEN 'consumed' THEN coalesce(participation->>'mode', 'open') = 'open' OR NOT vector_competitive_entry_lapsed(held.id)
    ELSE false END
$$;
CREATE FUNCTION vector_competitive_slots_used(task uuid) RETURNS integer LANGUAGE sql AS $$
  SELECT count(*)::integer FROM vector_competitive_reservations r JOIN vector_competitive_tasks t ON t.id = r.task_id
  WHERE r.task_id = task AND vector_competitive_holds_slot(r, t.draft->'participation')
$$;

CREATE OR REPLACE FUNCTION vector_competitive_reservation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  brief jsonb;
  sponsor_id text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Extending: only a reservation that still holds, only forwards, and never past the committed total or the deadline.
    IF OLD.state = 'active' AND NEW.state = 'active' AND OLD.expires_at > clock_timestamp() AND NEW.expires_at > OLD.expires_at
      AND (to_jsonb(NEW) - 'expires_at') = (to_jsonb(OLD) - 'expires_at') THEN
      SELECT draft INTO brief FROM vector_competitive_tasks WHERE id = NEW.task_id AND state = 'committed' FOR UPDATE;
      IF FOUND AND NEW.expires_at <= least((brief->>'submissionDeadline')::timestamptz,
        OLD.created_at + make_interval(mins => (brief->'participation'->>'maxHoldMinutes')::integer))
        AND brief->'participation'->>'maxHoldMinutes' IS NOT NULL THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'The agreement does not allow this extension' USING ERRCODE = '23514';
    END IF;
    IF OLD.state <> 'active' OR NEW.state = 'active' OR NEW.closed_at IS NULL
      OR (to_jsonb(NEW) - 'state' - 'closed_at') <> (to_jsonb(OLD) - 'state' - 'closed_at') THEN
      RAISE EXCEPTION 'Competitive reservation history is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT draft, owner_id INTO brief, sponsor_id FROM vector_competitive_tasks
    WHERE id = NEW.task_id AND state = 'committed' FOR UPDATE;
  IF NOT FOUND OR NEW.state <> 'active' OR NEW.operator_id IN (sponsor_id, brief->>'primaryReviewerId', brief->>'backupReviewerId')
    OR NEW.expires_at > (brief->>'submissionDeadline')::timestamptz
    OR NOT EXISTS (SELECT FROM vector_competitive_wallets WHERE user_id = NEW.operator_id AND address = NEW.payout_address)
    OR (SELECT status FROM vector_competitive_chain_observations WHERE task_id = NEW.task_id ORDER BY id DESC LIMIT 1) IS DISTINCT FROM 1
    OR vector_competitive_slots_used(NEW.task_id) >= (brief->>'capacity')::integer THEN
    RAISE EXCEPTION 'Competitive task is closed or at capacity' USING ERRCODE = '23514';
  END IF;
  IF (brief->'participation'->>'mode' IS NOT DISTINCT FROM 'assigned') <> (NEW.proposal_id IS NOT NULL)
    OR (NEW.proposal_id IS NOT NULL AND NOT EXISTS (SELECT FROM vector_proposals
      WHERE id = NEW.proposal_id AND task_id = NEW.task_id AND operator_id = NEW.operator_id AND state = 'accepted')) THEN
    RAISE EXCEPTION 'An assigned task needs an accepted proposal' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- As before (023), and: a failed entry that let go of an exclusive task cannot come back once somebody else has taken it.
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
    OR vector_competitive_passed_on(NEW.reservation_id)
    OR NOT EXISTS (SELECT FROM vector_competitive_entries WHERE reservation_id = NEW.reservation_id AND operator_id = NEW.operator_id
      AND task_id = NEW.task_id AND revision = NEW.revision - 1) THEN
    RAISE EXCEPTION 'The agreement does not allow this revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Whether somebody else has an exclusive task now. Who had it first or last does not matter: several participants may have let go
-- of it before. Callers hold the task's row lock, so of two who come back at once only one finds it free.
CREATE FUNCTION vector_competitive_passed_on(entry_reservation uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT FROM vector_competitive_reservations mine
    JOIN vector_competitive_tasks t ON t.id = mine.task_id AND coalesce(t.draft->'participation'->>'mode', 'open') <> 'open'
    JOIN vector_competitive_reservations other ON other.task_id = mine.task_id AND other.id <> mine.id
    WHERE mine.id = entry_reservation AND vector_competitive_holds_slot(other, t.draft->'participation'))
$$;
