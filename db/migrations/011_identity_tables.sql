-- Identity moves out of the single JSON state row into constrained relational tables:
-- accounts, sessions, legacy pilot API tokens, restricted marketplace credentials and reviewer grants.
-- The rows are copied exactly from the current payload (a malformed record aborts the migration), the copied
-- collections are then removed from the payload, and a CHECK keeps them from being written back.

CREATE TABLE vector_accounts (
  id TEXT PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9_-]{8,80}$'),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100 AND btrim(name) <> ''),
  email TEXT NOT NULL UNIQUE CHECK (char_length(email) <= 254 AND email = lower(btrim(email)) AND position('@' IN email) > 1),
  created_at TIMESTAMPTZ NOT NULL,
  password_hash TEXT NOT NULL CHECK (password_hash ~ '^scrypt\$16384\$8\$1\$[a-f0-9]{32}\$[a-f0-9]{128}$'),
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  email_verified_at TIMESTAMPTZ,
  email_verification_token_hash TEXT UNIQUE CHECK (email_verification_token_hash ~ '^[a-f0-9]{64}$'),
  email_verification_expires_at TIMESTAMPTZ,
  email_verification_sent_at TIMESTAMPTZ,
  password_reset_token_hash TEXT UNIQUE CHECK (password_reset_token_hash ~ '^[a-f0-9]{64}$'),
  password_reset_expires_at TIMESTAMPTZ,
  CHECK ((email_verification_token_hash IS NULL) = (email_verification_expires_at IS NULL)),
  CHECK ((password_reset_token_hash IS NULL) = (password_reset_expires_at IS NULL))
);

CREATE TABLE vector_account_sessions (
  token_hash TEXT PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  user_id TEXT NOT NULL REFERENCES vector_accounts(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX vector_account_sessions_user ON vector_account_sessions (user_id);
CREATE INDEX vector_account_sessions_expiry ON vector_account_sessions (expires_at);

-- Migration 001 created an unused vector_api_tokens table that no code ever wrote. Replace it with the constrained
-- form, refusing (rather than discarding data) if it unexpectedly holds rows.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM vector_api_tokens) THEN
    RAISE EXCEPTION 'vector_api_tokens holds rows; migrate them manually before applying 011';
  END IF;
END $$;
DROP TABLE vector_api_tokens;

CREATE TABLE vector_api_tokens (
  id TEXT PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9_-]{8,80}$'),
  user_id TEXT NOT NULL REFERENCES vector_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  prefix TEXT NOT NULL CHECK (char_length(prefix) BETWEEN 1 AND 32),
  created_at TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX vector_api_tokens_user ON vector_api_tokens (user_id);

CREATE TABLE vector_marketplace_credentials (
  id TEXT PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9_-]{8,80}$'),
  user_id TEXT NOT NULL REFERENCES vector_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  prefix TEXT NOT NULL CHECK (char_length(prefix) BETWEEN 1 AND 32),
  scopes TEXT[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 4
    AND scopes <@ ARRAY['tasks:read', 'reservations:write', 'submissions:write', 'submissions:read']::text[]),
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL CHECK (expires_at > created_at),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX vector_marketplace_credentials_user ON vector_marketplace_credentials (user_id);

-- Grants keep their history: revocation sets revoked_at and a later grant is a new row.
CREATE TABLE vector_reviewer_grants (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES vector_accounts(id) ON DELETE CASCADE,
  granted_by TEXT NOT NULL CHECK (char_length(granted_by) BETWEEN 1 AND 80),
  granted_at TIMESTAMPTZ NOT NULL,
  revoked_by TEXT CHECK (char_length(revoked_by) BETWEEN 1 AND 80),
  revoked_at TIMESTAMPTZ,
  CHECK ((revoked_by IS NULL) = (revoked_at IS NULL))
);
CREATE UNIQUE INDEX vector_reviewer_grants_active ON vector_reviewer_grants (user_id) WHERE revoked_at IS NULL;

INSERT INTO vector_accounts (id, name, email, created_at, password_hash, role, email_verified_at, email_verification_token_hash,
  email_verification_expires_at, email_verification_sent_at, password_reset_token_hash, password_reset_expires_at)
SELECT u->>'id', u->>'name', u->>'email', (u->>'createdAt')::timestamptz, u->>'passwordHash', COALESCE(u->>'role', 'member'), (u->>'emailVerifiedAt')::timestamptz,
  u->>'emailVerificationTokenHash', (u->>'emailVerificationExpiresAt')::timestamptz, (u->>'emailVerificationSentAt')::timestamptz,
  u->>'passwordResetTokenHash', (u->>'passwordResetExpiresAt')::timestamptz
FROM vector_pilot_state s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.payload->'users', '[]'::jsonb)) WITH ORDINALITY AS e(u, n)
WHERE s.id = 1 ORDER BY n;

INSERT INTO vector_account_sessions (token_hash, user_id, created_at, expires_at)
SELECT x->>'tokenHash', x->>'userId', (x->>'createdAt')::timestamptz, (x->>'expiresAt')::timestamptz
FROM vector_pilot_state s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.payload->'sessions', '[]'::jsonb)) AS e(x) WHERE s.id = 1;

INSERT INTO vector_api_tokens (id, user_id, name, token_hash, prefix, created_at, last_used_at, revoked_at)
SELECT x->>'id', x->>'userId', x->>'name', x->>'tokenHash', x->>'prefix', (x->>'createdAt')::timestamptz, (x->>'lastUsedAt')::timestamptz, (x->>'revokedAt')::timestamptz
FROM vector_pilot_state s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.payload->'apiTokens', '[]'::jsonb)) AS e(x) WHERE s.id = 1;

INSERT INTO vector_marketplace_credentials (id, user_id, name, token_hash, prefix, scopes, created_at, expires_at, revoked_at)
SELECT x->>'id', x->>'userId', x->>'name', x->>'tokenHash', x->>'prefix', ARRAY(SELECT jsonb_array_elements_text(x->'scopes')),
  (x->>'createdAt')::timestamptz, (x->>'expiresAt')::timestamptz, (x->>'revokedAt')::timestamptz
FROM vector_pilot_state s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.payload->'marketplaceCredentials', '[]'::jsonb)) AS e(x) WHERE s.id = 1;

INSERT INTO vector_reviewer_grants (user_id, granted_by, granted_at, revoked_by, revoked_at)
SELECT x->>'userId', x->>'grantedBy', (x->>'grantedAt')::timestamptz, x->>'revokedBy', (x->>'revokedAt')::timestamptz
FROM vector_pilot_state s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.payload->'reviewerGrants', '[]'::jsonb)) WITH ORDINALITY AS e(x, n)
WHERE s.id = 1 ORDER BY n;

UPDATE vector_pilot_state SET payload = payload - 'users' - 'sessions' - 'apiTokens' - 'marketplaceCredentials' - 'reviewerGrants', updated_at = NOW();

ALTER TABLE vector_pilot_state ADD CONSTRAINT vector_pilot_state_identity_normalized
  CHECK (NOT (payload ?| ARRAY['users', 'sessions', 'apiTokens', 'marketplaceCredentials', 'reviewerGrants']));
