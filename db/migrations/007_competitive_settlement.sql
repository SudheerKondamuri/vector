CREATE TABLE vector_competitive_settlement_receipts (
  task_id uuid NOT NULL REFERENCES vector_competitive_funding(task_id),
  tx_hash text NOT NULL CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
  block_hash text NOT NULL CHECK (block_hash ~ '^0x[0-9a-f]{64}$'),
  block_number bigint NOT NULL CHECK (block_number >= 0),
  event_index integer NOT NULL CHECK (event_index >= 0),
  event text NOT NULL CHECK (event IN ('funded', 'paid', 'refunded', 'unresolved')),
  content jsonb NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, tx_hash, block_hash, event_index)
);
CREATE TRIGGER competitive_settlement_audit_immutable BEFORE UPDATE OR DELETE ON vector_competitive_settlement_receipts
  FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER competitive_settlement_audit_retain BEFORE TRUNCATE ON vector_competitive_settlement_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
