-- Eligibility challenges: a participant may contest a specific human assessment that made another submission
-- the provisional winner. The challenger's own submission stays in submission_id; the contested assessment is
-- (target_submission_id, target_criterion). Existing rows are rejection or selection challenges and keep NULL targets.
ALTER TABLE vector_competitive_disputes
  ADD COLUMN target_submission_id uuid REFERENCES vector_competitive_submissions(id),
  ADD COLUMN target_criterion text,
  ADD CONSTRAINT vector_competitive_disputes_target_check CHECK ((target_submission_id IS NULL) = (target_criterion IS NULL)),
  ADD CONSTRAINT vector_competitive_disputes_kind_check CHECK (criterion IS NULL OR target_submission_id IS NULL),
  ADD CONSTRAINT vector_competitive_disputes_self_check CHECK (target_submission_id IS NULL OR target_submission_id <> submission_id);
CREATE INDEX competitive_disputes_task ON vector_competitive_disputes (task_id, created_at, id);
