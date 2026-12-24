-- A draft that starts from work its sponsor accepted and paid for in an earlier task (lib/work/follow-up.ts). The commitment
-- compares digests and seals which materials are still exactly that work, so this row alone claims nothing.
CREATE TABLE vector_follow_ups (
  task_id uuid PRIMARY KEY REFERENCES vector_competitive_tasks (id),
  submission_id uuid NOT NULL REFERENCES vector_competitive_submissions (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX vector_follow_up_submission ON vector_follow_ups (submission_id);
CREATE TRIGGER follow_up_immutable BEFORE UPDATE OR DELETE ON vector_follow_ups FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER follow_up_no_truncate BEFORE TRUNCATE ON vector_follow_ups FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
