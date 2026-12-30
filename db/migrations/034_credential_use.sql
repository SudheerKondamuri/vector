-- When each key was used last. Its owner sees whether an agent reaches Vector, and which key nobody needs any more. This has its own
-- table: an operation holds the row of the key until it is done, and a note about its use must not wait for that.
CREATE TABLE vector_credential_use (
  credential_id text PRIMARY KEY REFERENCES vector_marketplace_credentials(id) ON DELETE CASCADE,
  last_used_at timestamptz NOT NULL
);
