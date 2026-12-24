-- When scripts/backup-host.sh last finished, for the administration page. A backup never contains its own row.
CREATE TABLE vector_backups (finished_at timestamptz PRIMARY KEY DEFAULT clock_timestamp());

-- Restores from a backup. The escrow contract kept what it received after the backup was made; the records that led to it are lost.
-- scripts/after-restore.mjs writes the row before the application starts again. lib/competitive/restores.ts reads it.
CREATE TABLE vector_restores (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  restored_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The last sign of life in the restored records. What was recorded after it is lost.
  records_until timestamptz NOT NULL,
  -- The same by the chain's own clock: the last time these records know, and the time at the first look after the restore.
  chain_id integer,
  chain_known_until bigint,
  chain_resumed_at bigint,
  CHECK (records_until <= restored_at),
  CHECK ((chain_id IS NULL) = (chain_known_until IS NULL)),
  CHECK (chain_resumed_at >= chain_known_until)
);
