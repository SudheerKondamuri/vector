-- Replacing the wallet of an account. It affects only agreements made afterwards: every agreement keeps the addresses it was funded
-- and entered with, on the chain and in the tables of 004.

-- Every address that an account has proved it controls. None belongs to two accounts, not even one after the other, because old
-- agreements still pay it and still need its signature.
CREATE TABLE vector_wallet_addresses (
  address text PRIMARY KEY CHECK (address ~ '^0x[0-9a-f]{40}$'),
  user_id text NOT NULL,
  UNIQUE (address, user_id)
);
INSERT INTO vector_wallet_addresses (address, user_id) SELECT address, user_id FROM vector_competitive_wallets;

-- vector_competitive_wallets keeps the first wallet of an account. The newest change that was not cancelled comes after it.
CREATE TABLE vector_wallet_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL REFERENCES vector_competitive_wallets (user_id),
  address text NOT NULL,
  replaces text NOT NULL,
  -- Whether the old wallet signed as well. If it did not, it is lost, or somebody else is asking: then the change waits.
  confirmed boolean NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  effective_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  CHECK (address <> replaces),
  CHECK (effective_at >= requested_at + CASE WHEN confirmed THEN interval '0' ELSE interval '48 hours' END),
  CHECK (cancelled_at < effective_at),
  FOREIGN KEY (address, user_id) REFERENCES vector_wallet_addresses (address, user_id),
  FOREIGN KEY (replaces, user_id) REFERENCES vector_wallet_addresses (address, user_id)
);
CREATE INDEX vector_wallet_changes_account ON vector_wallet_changes (user_id, id DESC);

CREATE FUNCTION vector_claim_wallet_address() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- If another account has the address, it keeps it, and the foreign key refuses the row.
  INSERT INTO vector_wallet_addresses (address, user_id) VALUES (NEW.address, NEW.user_id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER wallet_address_claim BEFORE INSERT ON vector_competitive_wallets FOR EACH ROW EXECUTE FUNCTION vector_claim_wallet_address();
CREATE TRIGGER wallet_address_claim BEFORE INSERT ON vector_wallet_changes FOR EACH ROW EXECUTE FUNCTION vector_claim_wallet_address();
ALTER TABLE vector_competitive_wallets ADD FOREIGN KEY (address, user_id) REFERENCES vector_wallet_addresses (address, user_id);

-- The wallet that a new agreement uses. None while a change waits: the old wallet may be lost, and the new one does not count yet.
CREATE FUNCTION vector_usable_wallet(account text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN c.id IS NULL THEN w.address WHEN c.effective_at <= clock_timestamp() THEN c.address END
  FROM vector_competitive_wallets w LEFT JOIN LATERAL (SELECT * FROM vector_wallet_changes
    WHERE user_id = w.user_id AND cancelled_at IS NULL ORDER BY id DESC LIMIT 1) c ON true
  WHERE w.user_id = account
$$;

CREATE FUNCTION vector_wallet_change_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM FROM vector_competitive_wallets WHERE user_id = NEW.user_id FOR UPDATE;
    IF vector_usable_wallet(NEW.user_id) IS DISTINCT FROM NEW.replaces THEN
      RAISE EXCEPTION 'A change replaces the wallet in use, one change at a time' USING ERRCODE = '23514';
    END IF;
  ELSIF to_jsonb(NEW) - 'cancelled_at' <> to_jsonb(OLD) - 'cancelled_at' OR OLD.cancelled_at IS NOT NULL OR OLD.effective_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'A change can only be cancelled, and only before it takes effect' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER wallet_change_guard BEFORE INSERT OR UPDATE ON vector_wallet_changes FOR EACH ROW EXECUTE FUNCTION vector_wallet_change_guard();
CREATE TRIGGER immutable_rows BEFORE DELETE ON vector_wallet_changes FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER immutable_history BEFORE TRUNCATE ON vector_wallet_changes FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON vector_wallet_addresses FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER immutable_history BEFORE TRUNCATE ON vector_wallet_addresses FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();

-- Recovering the account stops a change that still waits: whoever asked for it knew the old password. A change that is made at the
-- same moment removes the same challenge, so the recovery has to start over, and then it sees that change too.
CREATE FUNCTION vector_wallet_change_stop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM vector_competitive_wallet_challenges WHERE user_id = NEW.id;
  UPDATE vector_wallet_changes SET cancelled_at = clock_timestamp()
    WHERE user_id = NEW.id AND cancelled_at IS NULL AND effective_at > clock_timestamp();
  RETURN NEW;
END;
$$;
CREATE TRIGGER wallet_change_stop AFTER UPDATE OF password_hash ON vector_accounts FOR EACH ROW
  WHEN (OLD.password_hash <> NEW.password_hash) EXECUTE FUNCTION vector_wallet_change_stop();

-- A reservation pays the wallet in use when it is made. (The other rules for reservations are in 024.)
CREATE FUNCTION vector_competitive_payout_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF vector_usable_wallet(NEW.operator_id) IS DISTINCT FROM NEW.payout_address THEN
    RAISE EXCEPTION 'A reservation pays the wallet that the account uses' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER competitive_payout_guard BEFORE INSERT ON vector_competitive_reservations FOR EACH ROW EXECUTE FUNCTION vector_competitive_payout_guard();

-- What the wallet signs when it replaces another one names that other one.
ALTER TABLE vector_competitive_wallet_challenges ADD COLUMN replaces text;
