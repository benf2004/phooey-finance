-- Keep the old rows intact until the resumable backfill has completed. Identity
-- version still exclusively signals whether the household is enabled.
ALTER TABLE budget_generation ADD COLUMN active_ledger TEXT NOT NULL DEFAULT 'base';
ALTER TABLE budget_generation ADD COLUMN backfill_cursor INTEGER NOT NULL DEFAULT 0;
DROP TRIGGER budget_skip_deleted;
DROP INDEX budget_posted;
DROP INDEX budget_category;
DROP INDEX budget_provider;
DROP INDEX budget_date;
ALTER TABLE budget_records RENAME TO budget_records_v4;
CREATE TABLE budget_records (
  collection TEXT NOT NULL,
  record_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body)),
  ledger TEXT NOT NULL DEFAULT 'base',
  record_version INTEGER NOT NULL DEFAULT 0 CHECK(record_version>=0),
  PRIMARY KEY(ledger,collection,record_id)
);
CREATE INDEX budget_posted ON budget_records(ledger,json_extract(body,'$.accountId'),json_extract(body,'$.date'),record_id) WHERE collection='transactions';
CREATE INDEX budget_category ON budget_records(ledger,json_extract(body,'$.categoryId'),json_extract(body,'$.date'),record_id) WHERE collection='transactions';
CREATE INDEX budget_date ON budget_records(ledger,json_extract(body,'$.date'),record_id) WHERE collection='transactions';
CREATE INDEX budget_split_date ON budget_records(ledger,json_extract(body,'$.date'),record_id) WHERE collection='transactions' AND json_type(body,'$.splits')='array';
CREATE UNIQUE INDEX budget_provider ON budget_records(ledger,json_extract(body,'$.accountId'),json_extract(body,'$.providerId')) WHERE collection='transactions' AND json_extract(body,'$.providerId') IS NOT NULL;
-- Inactive generations are staging or garbage. Only an explicit removal from
-- the live ledger opts out of future imports of a provider record.
CREATE TRIGGER budget_skip_deleted AFTER DELETE ON budget_records
  WHEN OLD.collection='transactions' AND json_extract(OLD.body,'$.source') IN ('simplefin','lunchflow')
    AND json_extract(OLD.body,'$.providerId') IS NOT NULL
    AND OLD.ledger=(SELECT active_ledger FROM budget_generation WHERE singleton=1)
    AND EXISTS(SELECT 1 FROM budget_identity WHERE version=1)
  BEGIN
    INSERT OR IGNORE INTO budget_bank_skips(account,provider)
      VALUES(json_extract(OLD.body,'$.accountId'),json_extract(OLD.body,'$.providerId'));
  END;
UPDATE budget_generation SET schema_version=5 WHERE NOT EXISTS(SELECT 1 FROM budget_records_v4);
