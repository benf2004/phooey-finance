-- Preserve the encrypted SimpleFIN connection and its in-flight sync.
UPDATE budget_jobs
SET status='cancelled', lease=NULL, lease_until=0, error=NULL
WHERE kind='sync' AND status IN ('queued','running','paused','failed')
  AND generation IN (SELECT generation FROM budget_connection WHERE singleton<>1);

CREATE TABLE budget_connection_single (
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
INSERT INTO budget_connection_single SELECT * FROM budget_connection WHERE singleton=1;
DROP TABLE budget_connection;
ALTER TABLE budget_connection_single RENAME TO budget_connection;
CREATE UNIQUE INDEX budget_connection_generation ON budget_connection(generation);

DROP TRIGGER budget_skip_deleted;
CREATE TRIGGER budget_skip_deleted AFTER DELETE ON budget_records
  WHEN OLD.collection='transactions' AND json_extract(OLD.body,'$.source') = 'simplefin'
    AND json_extract(OLD.body,'$.providerId') IS NOT NULL
    AND OLD.ledger=(SELECT active_ledger FROM budget_generation WHERE singleton=1)
    AND EXISTS(SELECT 1 FROM budget_identity WHERE version=1)
  BEGIN
    INSERT OR IGNORE INTO budget_bank_skips(account,provider)
      VALUES(json_extract(OLD.body,'$.accountId'),json_extract(OLD.body,'$.providerId'));
  END;
