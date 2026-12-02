CREATE TABLE vector_competitive_wallet_challenges (
  user_id text PRIMARY KEY,
  address text NOT NULL CHECK (address ~ '^0x[0-9a-f]{40}$'),
  message text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE vector_competitive_wallets (
  user_id text PRIMARY KEY,
  address text NOT NULL UNIQUE CHECK (address ~ '^0x[0-9a-f]{40}$'),
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE vector_competitive_appointments (
  task_id uuid NOT NULL REFERENCES vector_competitive_manifests(task_id),
  user_id text NOT NULL REFERENCES vector_competitive_wallets(user_id),
  accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, user_id)
);

CREATE TABLE vector_competitive_funding (
  task_id uuid PRIMARY KEY REFERENCES vector_competitive_manifests(task_id),
  sponsor text NOT NULL CHECK (sponsor ~ '^0x[0-9a-f]{40}$'),
  primary_wallet text NOT NULL CHECK (primary_wallet ~ '^0x[0-9a-f]{40}$'),
  backup_wallet text NOT NULL CHECK (backup_wallet ~ '^0x[0-9a-f]{40}$'),
  escrow_key text NOT NULL UNIQUE CHECK (escrow_key ~ '^0x[0-9a-f]{64}$'),
  CHECK (sponsor <> primary_wallet AND sponsor <> backup_wallet AND primary_wallet <> backup_wallet),
  planned_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE vector_competitive_chain_observations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_funding(task_id),
  block_number bigint NOT NULL CHECK (block_number >= 0),
  block_hash text NOT NULL CHECK (block_hash ~ '^0x[0-9a-f]{64}$'),
  status smallint NOT NULL CHECK (status BETWEEN 0 AND 4),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX competitive_chain_observation_task ON vector_competitive_chain_observations (task_id, id DESC);

CREATE TABLE vector_competitive_reservations (
  id uuid PRIMARY KEY,
  task_id uuid NOT NULL REFERENCES vector_competitive_funding(task_id),
  operator_id text NOT NULL REFERENCES vector_competitive_wallets(user_id),
  payout_address text NOT NULL CHECK (payout_address ~ '^0x[0-9a-f]{40}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'released', 'expired', 'consumed')),
  closed_at timestamptz,
  CHECK (expires_at > created_at AND (state = 'active') = (closed_at IS NULL))
);
CREATE UNIQUE INDEX competitive_active_entry ON vector_competitive_reservations(task_id, operator_id)
  WHERE state IN ('active', 'consumed');
CREATE INDEX competitive_operator_history ON vector_competitive_reservations (operator_id, created_at DESC);

CREATE FUNCTION vector_competitive_reservation_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  brief jsonb;
  sponsor_id text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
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
    OR (SELECT count(*) FROM vector_competitive_reservations WHERE task_id = NEW.task_id
          AND (state = 'consumed' OR (state = 'active' AND expires_at > clock_timestamp()))) >= (brief->>'capacity')::integer THEN
    RAISE EXCEPTION 'Competitive task is closed or at capacity' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER competitive_reservation_guard BEFORE INSERT OR UPDATE ON vector_competitive_reservations
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_reservation_guard();
CREATE TRIGGER competitive_reservation_immutable BEFORE DELETE ON vector_competitive_reservations
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_funding_immutable BEFORE UPDATE OR DELETE ON vector_competitive_funding
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_wallet_immutable BEFORE UPDATE OR DELETE ON vector_competitive_wallets
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_appointment_immutable BEFORE UPDATE OR DELETE ON vector_competitive_appointments
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_observation_immutable BEFORE UPDATE OR DELETE ON vector_competitive_chain_observations
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
