-- Retain the existing encrypted SimpleFIN connection, generation and mappings.
CREATE TABLE IF NOT EXISTS budget_connections_new (
  singleton INTEGER PRIMARY KEY CHECK(singleton IN (1,2)),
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


INSERT INTO budget_connections_new SELECT * FROM budget_connection;
DROP TABLE budget_connection;
ALTER TABLE budget_connections_new RENAME TO budget_connection;
CREATE UNIQUE INDEX budget_connection_generation ON budget_connection(generation);
DROP INDEX active_sync;
CREATE UNIQUE INDEX active_sync ON budget_jobs(generation) WHERE kind='sync' AND status IN ('queued','running');
CREATE TABLE budget_import_batches(
  job TEXT NOT NULL, id TEXT NOT NULL, prior TEXT, imported TEXT,
  PRIMARY KEY(job,id)
);
CREATE TABLE budget_recovery(
  id TEXT PRIMARY KEY, created INTEGER NOT NULL DEFAULT(unixepoch()),
  reason TEXT NOT NULL, size INTEGER NOT NULL, revision INTEGER NOT NULL
);
DROP TRIGGER budget_skip_deleted;
CREATE TRIGGER budget_skip_deleted AFTER DELETE ON budget_records
  WHEN OLD.collection='transactions' AND json_extract(OLD.body,'$.source') IN ('simplefin','lunchflow')
    AND json_extract(OLD.body,'$.providerId') IS NOT NULL
    AND EXISTS(SELECT 1 FROM budget_identity WHERE version=1)
  BEGIN
    INSERT OR IGNORE INTO budget_bank_skips(account,provider)
      VALUES(json_extract(OLD.body,'$.accountId'),json_extract(OLD.body,'$.providerId'));
  END;
