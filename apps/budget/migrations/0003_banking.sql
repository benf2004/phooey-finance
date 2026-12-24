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
