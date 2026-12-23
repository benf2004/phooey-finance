CREATE TABLE IF NOT EXISTS budget_connection (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  actor TEXT NOT NULL,
  secret TEXT NOT NULL,
  generation TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '[]',
  selected TEXT NOT NULL DEFAULT '[]',
  mappings TEXT NOT NULL DEFAULT '{}',
  first_day TEXT,
  last_success INTEGER,
  last_try INTEGER,
  status TEXT NOT NULL,
  error TEXT
);

CREATE TABLE IF NOT EXISTS budget_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('import','sync')),
  actor TEXT NOT NULL,
  fingerprint TEXT UNIQUE,
  generation TEXT,
  payload TEXT NOT NULL,
  processed INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created INTEGER NOT NULL DEFAULT (unixepoch()),
  updated INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE UNIQUE INDEX IF NOT EXISTS active_sync ON budget_jobs(kind) WHERE kind='sync' AND status IN ('queued','running');
CREATE INDEX IF NOT EXISTS recent_budget_jobs ON budget_jobs(updated DESC);
CREATE INDEX IF NOT EXISTS recover_budget_jobs ON budget_jobs(status, lease_until);

CREATE TABLE IF NOT EXISTS budget_limits (
  name TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS budget_job_guards (
  id TEXT PRIMARY KEY,
  valid INTEGER NOT NULL CHECK(valid = 1)
);

-- A user deletion must survive the next overlapping history window. Keep
-- provider IDs local to the affected account, never the transaction itself.
CREATE TABLE IF NOT EXISTS budget_bank_skips (
  account TEXT NOT NULL,
  provider TEXT NOT NULL,
  PRIMARY KEY(account, provider)
);
CREATE TRIGGER IF NOT EXISTS budget_skip_deleted AFTER DELETE ON budget_records
  WHEN OLD.collection='transactions' AND json_extract(OLD.body,'$.source')='simplefin'
    AND json_extract(OLD.body,'$.providerId') IS NOT NULL
    AND EXISTS(SELECT 1 FROM budget_identity WHERE version=1)
  BEGIN
    INSERT OR IGNORE INTO budget_bank_skips(account,provider)
      VALUES(json_extract(OLD.body,'$.accountId'),json_extract(OLD.body,'$.providerId'));
  END;
