CREATE INDEX tx_transfer ON transactions(transfer_id) WHERE transfer_id IS NOT NULL;
CREATE INDEX tx_matching ON transactions(amount,posted) WHERE deleted=0 AND pending=0 AND transfer_id IS NULL;
CREATE INDEX split_transaction ON splits(transaction_id);
CREATE INDEX transfer_import_status ON jobs(kind,status);

CREATE TABLE transfer_links (
  transaction_id TEXT PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  transfer_id TEXT NOT NULL,
  original_type TEXT NOT NULL CHECK(original_type IN ('expense','income','transfer')),
  original_category_id TEXT,
  automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1))
);
CREATE TABLE transfer_dismissals (
  first_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  second_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  PRIMARY KEY(first_id,second_id),
  CHECK(first_id<second_id)
);
CREATE INDEX dismissal_second ON transfer_dismissals(second_id);
CREATE INDEX link_transfer ON transfer_links(transfer_id);

/* An explicit unlink on either side applies to that pair, not to either account. */
CREATE VIEW legacy_transfer_dismissals AS
  SELECT MIN(a.id,b.id) first_id, MAX(a.id,b.id) second_id
  FROM audit l JOIN transactions a ON a.id=l.entity_id
  JOIN transactions b ON b.id=json_extract(l.after_json,'$.other')
  WHERE l.action='transfer.link' AND a.id<>b.id AND json_valid(l.after_json)
    AND json_extract(l.after_json,'$.transfer_id') IN
      (SELECT json_extract(before_json,'$.transfer_id') FROM audit WHERE action='transfer.unlink' AND json_valid(before_json))
    AND (a.transfer_id IS NULL OR a.transfer_id IS NOT b.transfer_id);
INSERT OR IGNORE INTO transfer_dismissals SELECT * FROM legacy_transfer_dismissals;

CREATE VIEW transfer_eligible AS
  SELECT t.id,t.account_id,t.amount,t.posted,t.revision,a.currency
  FROM transactions t JOIN accounts a ON a.id=t.account_id
  WHERE t.deleted=0 AND t.pending=0 AND t.transfer_id IS NULL AND t.amount<>0
    AND a.archived=0 AND NOT EXISTS (SELECT 1 FROM splits WHERE transaction_id=t.id);

/* Look up from either leg using the partial index on signed amount and posting date.
   Count dismissed matches as rivals. Dismissing one option never approves another. */
CREATE VIEW transfer_options AS
  SELECT a.id source_id,b.id other_id,a.amount,a.posted,
    a.revision source_revision,b.revision other_revision
  FROM transfer_eligible a JOIN transfer_eligible b
    ON b.amount=-a.amount AND b.currency=a.currency AND b.account_id<>a.account_id
    AND b.posted BETWEEN date(a.posted,'-3 days') AND date(a.posted,'+3 days');
CREATE VIEW transfer_suggestions AS
  SELECT p.*, EXISTS(SELECT 1 FROM tax_payments WHERE transaction_id IN (p.source_id,p.other_id)) tax_payment
  FROM transfer_options p
  WHERE NOT EXISTS (SELECT 1 FROM transfer_dismissals
    WHERE first_id=MIN(p.source_id,p.other_id) AND second_id=MAX(p.source_id,p.other_id));

CREATE VIEW transfer_imports AS
  SELECT 1 busy FROM jobs WHERE kind IN ('sync','import') AND status IN ('queued','running') LIMIT 1;
/* A failed CSV can still have a rival in its unprocessed tail. Do not infer
   a unique partner from a partial file. Revisit these rows after retry. */
CREATE VIEW incomplete_csv_entries AS
  SELECT t.id FROM transactions t JOIN jobs j ON t.import_id=json_extract(j.payload,'$.importId')
  WHERE j.kind='import' AND j.status='failed';
CREATE VIEW automatic_transfer_options AS
  SELECT p.*
  FROM transfer_suggestions p
  WHERE p.tax_payment=0 AND NOT EXISTS(SELECT 1 FROM transfer_imports)
    AND NOT EXISTS(SELECT 1 FROM incomplete_csv_entries WHERE id IN (p.source_id,p.other_id))
    AND NOT EXISTS(SELECT 1 FROM transfer_options x WHERE x.source_id=p.source_id AND x.other_id<>p.other_id)
    AND NOT EXISTS(SELECT 1 FROM transfer_options y WHERE y.source_id=p.other_id AND y.other_id<>p.source_id);
CREATE VIEW automatic_transfer_pairs AS
  SELECT source_id outgoing_id,other_id incoming_id,source_revision outgoing_revision,other_revision incoming_revision
  FROM automatic_transfer_options WHERE amount<0;

/* Insert work in the same transaction as the change. The initial fill is the one-time
   history scan. No bank connection is required and a restart keeps the remaining rows. */
CREATE TABLE transfer_queue (
  transaction_id TEXT PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL
);
INSERT INTO transfer_queue SELECT id,revision FROM transfer_eligible;
CREATE TABLE transfer_scan (
  id INTEGER PRIMARY KEY CHECK(id=1),
  version INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0
);
INSERT INTO transfer_scan(id) VALUES(1);

CREATE TRIGGER match_new_entry AFTER INSERT ON transactions
WHEN NEW.deleted=0 AND NEW.pending=0 AND NEW.transfer_id IS NULL AND NEW.amount<>0
BEGIN
  INSERT INTO transfer_queue VALUES(NEW.id,NEW.revision)
    ON CONFLICT(transaction_id) DO UPDATE SET revision=excluded.revision;
END;
CREATE TRIGGER match_changed_entry AFTER UPDATE OF posted,amount,account_id,pending,deleted ON transactions
WHEN NEW.deleted=0 AND NEW.pending=0 AND NEW.transfer_id IS NULL AND NEW.amount<>0
  AND (NEW.posted<>OLD.posted OR NEW.amount<>OLD.amount OR NEW.account_id<>OLD.account_id
    OR NEW.pending<>OLD.pending OR NEW.deleted<>OLD.deleted)
BEGIN
  INSERT INTO transfer_queue VALUES(NEW.id,NEW.revision)
    ON CONFLICT(transaction_id) DO UPDATE SET revision=excluded.revision;
END;
CREATE TRIGGER match_unsplit AFTER DELETE ON splits
WHEN EXISTS(SELECT 1 FROM transfer_eligible WHERE id=OLD.transaction_id)
BEGIN
  INSERT INTO transfer_queue SELECT id,revision FROM transactions WHERE id=OLD.transaction_id
    ON CONFLICT(transaction_id) DO UPDATE SET revision=excluded.revision;
END;
CREATE TRIGGER match_reactivated AFTER UPDATE OF archived,currency ON accounts
WHEN NEW.archived=0 AND (OLD.archived=1 OR NEW.currency<>OLD.currency)
BEGIN
  INSERT INTO transfer_queue SELECT id,revision FROM transfer_eligible WHERE account_id=NEW.id
    ON CONFLICT(transaction_id) DO UPDATE SET revision=excluded.revision;
END;
CREATE TRIGGER match_retried_import AFTER UPDATE OF status ON jobs
WHEN NEW.kind='import' AND OLD.status='failed' AND NEW.status='queued'
BEGIN
  INSERT INTO transfer_queue SELECT id,revision FROM transactions WHERE import_id=json_extract(NEW.payload,'$.importId')
    ON CONFLICT(transaction_id) DO UPDATE SET revision=excluded.revision;
END;
CREATE TRIGGER match_state_changed AFTER UPDATE OF transfer_id ON transactions
WHEN OLD.transfer_id IS NOT NEW.transfer_id
BEGIN
  UPDATE transfer_scan SET version=version+1;
  DELETE FROM transfer_queue WHERE transaction_id=NEW.id;
  /* Removing an account also clears the surviving entry's link. */
  UPDATE transactions SET
    type=l.original_type,category_id=c.id,
    reviewed=CASE WHEN l.original_category_id IS NOT NULL AND c.id IS NULL THEN 0 ELSE reviewed END
    FROM transfer_links l LEFT JOIN categories c ON c.id=l.original_category_id AND c.type=l.original_type
    WHERE NEW.transfer_id IS NULL AND NEW.type='transfer' AND transactions.id=NEW.id
      AND l.transaction_id=NEW.id AND l.transfer_id=OLD.transfer_id;
  DELETE FROM transfer_links WHERE transaction_id=NEW.id AND transfer_id=OLD.transfer_id;
END;
