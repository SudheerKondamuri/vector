-- Bounded chain reconciliation. Each funded task has one cursor: the next block to scan for its escrow events and the
-- hash of the last scanned block (so a reorganization below the cursor is detected instead of silently skipped).
-- Scans advance in bounded chunks from this cursor, never from block 0, and stop once the terminal receipt is recorded.
-- One row per task, updated in place: reconciliation adds no per-request rows.
CREATE TABLE vector_competitive_chain_cursors (
  task_id uuid PRIMARY KEY REFERENCES vector_competitive_funding(task_id),
  next_block bigint NOT NULL CHECK (next_block >= 0),
  anchor_hash text CHECK (anchor_hash ~ '^0x[0-9a-f]{64}$'),
  complete boolean NOT NULL DEFAULT false,
  last_error text CHECK (char_length(last_error) <= 200),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (anchor_hash IS NULL OR next_block > 0)
);

-- Existing intents predate the cursor: scan them from the start of the (local, disposable) chain once.
INSERT INTO vector_competitive_chain_cursors (task_id, next_block)
SELECT task_id, 0 FROM vector_competitive_funding ON CONFLICT DO NOTHING;

CREATE INDEX competitive_chain_cursors_pending ON vector_competitive_chain_cursors (updated_at) WHERE NOT complete;
