-- Limits for sign-in, emails and account events leave the single state row (001). That row is written again as a whole for every
-- change, and the last two only ever grew.

CREATE TABLE vector_auth_attempts (
  key text PRIMARY KEY CHECK (key ~ '^[a-f0-9]{64}$'),
  count integer NOT NULL CHECK (count >= 0),
  reset_at timestamptz NOT NULL
);

CREATE TABLE vector_outbox (
  id text PRIMARY KEY CHECK (id ~ '^[a-zA-Z0-9_-]{8,80}$'),
  type text NOT NULL CHECK (type IN ('email-verification', 'password-reset', 'invitation', 'wallet-change')),
  recipient text NOT NULL,
  -- Sealed with SESSION_SECRET, because most of them hold a link that signs somebody in.
  payload text NOT NULL,
  created_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 10),
  claimed_at timestamptz,
  sent_at timestamptz,
  error_message text
);
CREATE INDEX vector_outbox_waiting ON vector_outbox (created_at) WHERE sent_at IS NULL;
-- Anybody can ask for a recovery email, and each request looks at what the address was sent lately.
CREATE INDEX vector_outbox_recipient ON vector_outbox (recipient, created_at);

INSERT INTO vector_outbox (id, type, recipient, payload, created_at, attempts, sent_at, error_message)
SELECT m->>'id', m->>'type', m->>'to', m->'payload'->>'encrypted', (m->>'createdAt')::timestamptz, least((m->>'attempts')::int, 10), (m->>'sentAt')::timestamptz, m->>'errorMessage'
FROM vector_pilot_state s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.payload->'outbox', '[]'::jsonb)) AS e(m) WHERE m->'payload' ? 'encrypted';

-- vector_audit_events exists since 001 and was never written.
INSERT INTO vector_audit_events (actor_id, resource_type, resource_id, event_type, message, created_at)
SELECT m->>'accountId', 'account', m->>'accountId', m->>'type', m->>'message', (m->>'at')::timestamptz
FROM vector_pilot_state s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.payload->'events', '[]'::jsonb)) WITH ORDINALITY AS e(m, n) WHERE m ? 'accountId' ORDER BY n;
CREATE INDEX vector_audit_events_resource ON vector_audit_events (resource_type, resource_id, id);
CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON vector_audit_events FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();

UPDATE vector_pilot_state SET payload = payload || jsonb_build_object('attempts', '[]'::jsonb, 'outbox', '[]'::jsonb, 'events',
  COALESCE((SELECT jsonb_agg(m ORDER BY n) FROM jsonb_array_elements(COALESCE(payload->'events', '[]'::jsonb)) WITH ORDINALITY AS e(m, n) WHERE NOT m ? 'accountId'), '[]'::jsonb));
