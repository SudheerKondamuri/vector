-- Escrow generation 4 (policy set vector-mvp-provisional@4): an outcome that the agreement's rules establish stands unless a
-- reviewer settles first. See docs/VECTOR_SETTLEMENT_DESIGN.md.

-- An agreement that automatic checks decide can do without reviewers: then neither has a wallet.
ALTER TABLE vector_competitive_funding ALTER COLUMN primary_wallet DROP NOT NULL, ALTER COLUMN backup_wallet DROP NOT NULL,
  ADD CONSTRAINT vector_competitive_funding_reviewers CHECK ((primary_wallet IS NULL) = (backup_wallet IS NULL));

-- 'proposed': an outcome was announced on chain. 'attestor-retired': the attestor withdrew from the agreement.
ALTER TABLE vector_competitive_settlement_receipts DROP CONSTRAINT vector_competitive_settlement_receipts_event_check,
  ADD CONSTRAINT vector_competitive_settlement_receipts_event_check
    CHECK (event IN ('funded', 'paid', 'refunded', 'unresolved', 'unresolved-refunded', 'proposed', 'attestor-retired'));

-- Signatures of outcomes by somebody other than a reviewer. Each was verified before it was stored, and anybody can send it.
--   proposal          the attestor, or the sponsor where the agreement has none (any more), announces the frozen resolution
--   release-sponsor   the sponsor wants accepted work paid at once
--   release-attestor  the attestor agrees
--   retirement        the attestor withdraws from the agreement, which cancels an announcement it did not make
CREATE TABLE vector_competitive_outcome_signatures (
  task_id uuid NOT NULL REFERENCES vector_competitive_funding(task_id),
  kind text NOT NULL CHECK (kind IN ('proposal', 'release-sponsor', 'release-attestor', 'retirement')),
  signer text NOT NULL CHECK (signer ~ '^0x[0-9a-f]{40}$'),
  resolution_digest text CHECK (resolution_digest ~ '^[0-9a-f]{64}$'),
  signature text NOT NULL CHECK (signature ~ '^0x[0-9a-f]{130}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, kind, signer),
  CHECK ((resolution_digest IS NULL) = (kind = 'retirement'))
);
CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON vector_competitive_outcome_signatures FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER immutable_history BEFORE TRUNCATE ON vector_competitive_outcome_signatures FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
