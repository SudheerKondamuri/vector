-- A reviewer who declines an appointment, so that the sponsor knows and can choose somebody else (lib/competitive/appointments.ts).
-- An acceptance (vector_competitive_appointments) counts more than an earlier refusal: people may change their mind that way.
CREATE TABLE vector_appointment_refusals (
  task_id uuid NOT NULL REFERENCES vector_competitive_manifests (task_id),
  user_id text NOT NULL,
  reason text CHECK (char_length(reason) BETWEEN 1 AND 500),
  declined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (task_id, user_id)
);
CREATE TRIGGER appointment_refusal_immutable BEFORE UPDATE OR DELETE ON vector_appointment_refusals FOR EACH ROW EXECUTE FUNCTION vector_competitive_forbid_write();
CREATE TRIGGER appointment_refusal_no_truncate BEFORE TRUNCATE ON vector_appointment_refusals FOR EACH STATEMENT EXECUTE FUNCTION vector_competitive_forbid_write();
