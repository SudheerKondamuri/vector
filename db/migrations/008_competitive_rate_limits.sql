-- Per-account request budgets for the competitive marketplace API.
-- Counters are shared by every web process. They are operational state, not evidence: rows are expired and deleted.
CREATE TABLE vector_competitive_rate_limits (
  principal text NOT NULL CHECK (length(principal) BETWEEN 1 AND 200),
  class text NOT NULL CHECK (class IN ('discovery', 'read', 'write')),
  window_start timestamptz NOT NULL,
  hits integer NOT NULL CHECK (hits > 0),
  PRIMARY KEY (principal, class, window_start)
);
CREATE INDEX competitive_rate_limit_expiry ON vector_competitive_rate_limits (window_start);
