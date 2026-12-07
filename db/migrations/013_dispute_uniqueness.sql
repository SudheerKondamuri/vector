-- One challenge per participant per contested decision. Migration 006 made (submission_id, criterion) unique with
-- NULLS NOT DISTINCT, which was correct while every challenge without a criterion was a selection challenge.
-- Migration 010 added eligibility challenges, which also have a NULL criterion and name their target in
-- (target_submission_id, target_criterion). Under the old key a participant who had challenged the selection could not
-- challenge an eligibility decision (or a second one), and vice versa. The key now includes the target.
DO $$
DECLARE old_name text;
BEGIN
  SELECT c.conname INTO old_name FROM pg_constraint c
    WHERE c.conrelid = 'vector_competitive_disputes'::regclass AND c.contype = 'u'
      AND (SELECT array_agg(a.attname::text ORDER BY a.attname) FROM unnest(c.conkey) AS k(n)
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n) = ARRAY['criterion', 'submission_id'];
  IF old_name IS NULL THEN
    RAISE EXCEPTION 'Expected the migration 006 unique constraint on vector_competitive_disputes (submission_id, criterion).';
  END IF;
  EXECUTE format('ALTER TABLE vector_competitive_disputes DROP CONSTRAINT %I', old_name);
END $$;

ALTER TABLE vector_competitive_disputes ADD CONSTRAINT vector_competitive_disputes_challenge_key
  UNIQUE NULLS NOT DISTINCT (submission_id, criterion, target_submission_id, target_criterion);
