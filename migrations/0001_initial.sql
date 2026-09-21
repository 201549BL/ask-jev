CREATE TABLE invocations (
  id TEXT PRIMARY KEY,
  requester TEXT NOT NULL,
  eligible INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','processing','retry','posting','uncertain','replied','preview','failed','ignored')),
  event_json TEXT NOT NULL,
  checkpoint_json TEXT NOT NULL DEFAULT '{}',
  reply_text TEXT,
  reply_id TEXT,
  failure TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX work_due ON invocations(status, next_attempt, lease_until);
CREATE TABLE months (
  month TEXT PRIMARY KEY,
  ceiling INTEGER NOT NULL CHECK(ceiling >= 0),
  hosting INTEGER NOT NULL CHECK(hosting >= 0)
);
-- Integer microdollars. An unreconciled attempt retains its full reservation.
CREATE TABLE spend (
  id TEXT PRIMARY KEY,
  month TEXT NOT NULL REFERENCES months(month),
  invocation TEXT,
  stage TEXT NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved >= 0),
  actual INTEGER CHECK(actual >= 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX spend_month ON spend(month);
CREATE INDEX spend_invocation ON spend(invocation, stage);
CREATE VIEW monthly_spend AS
  SELECT m.month, m.ceiling, m.hosting,
    m.hosting + COALESCE(SUM(COALESCE(s.actual, s.reserved)), 0) AS committed,
    COALESCE(SUM(CASE WHEN s.actual IS NULL THEN s.reserved ELSE 0 END), 0) AS pending
  FROM months m LEFT JOIN spend s ON s.month = m.month GROUP BY m.month;
