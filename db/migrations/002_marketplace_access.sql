-- Extend the existing transactional state without replacing historical tokens or decisions.
UPDATE vector_pilot_state
SET payload = jsonb_build_object('marketplaceCredentials', '[]'::jsonb, 'reviewerGrants', '[]'::jsonb) || payload
WHERE NOT (payload ? 'marketplaceCredentials' AND payload ? 'reviewerGrants');

-- Legacy releases retain their rows. Only the active reservation occupies this key.
ALTER TABLE vector_task_reservations
  DROP CONSTRAINT IF EXISTS vector_task_reservations_task_id_operator_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS vector_task_reservations_one_active_operator
  ON vector_task_reservations (task_id, operator_id) WHERE released_at IS NULL;
