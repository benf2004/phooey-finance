/* A generation of zero is a legacy deployment which has not entered the rollout. */
CREATE TABLE product_routes (
  workspace TEXT NOT NULL REFERENCES workspaces(id),
  product TEXT NOT NULL CHECK(product IN ('finance','invoicer')),
  state TEXT NOT NULL CHECK(state IN ('dedicated','draining','shared','quarantined')),
  target TEXT,
  generation INTEGER NOT NULL DEFAULT 0 CHECK(generation>=0),
  resource TEXT UNIQUE,
  fingerprint TEXT UNIQUE,
  PRIMARY KEY(workspace,product),
  CHECK(generation=0 AND state IN ('dedicated','draining','quarantined') OR
    generation>0 AND target IS NOT NULL AND resource IS NOT NULL AND fingerprint IS NOT NULL)
);
INSERT INTO product_routes(workspace,product,state)
 SELECT id,'finance','dedicated' FROM workspaces
 UNION ALL SELECT id,'invoicer','dedicated' FROM workspaces;
/* Completed closures drop their workspace reference. The original owner
   remains permanently attached to the retired slot. */
UPDATE product_routes SET state='quarantined' WHERE workspace IN (
 SELECT w.id FROM workspaces w JOIN suite_closures c ON c.customer=w.owner WHERE c.stage='complete'
);
CREATE TRIGGER initialize_product_routes AFTER INSERT ON workspaces BEGIN
 INSERT INTO product_routes(workspace,product,state)
 VALUES(NEW.id,'finance','dedicated'),(NEW.id,'invoicer','dedicated');
END;
CREATE VIEW routable_workspaces AS
 SELECT workspace FROM product_routes
 WHERE state IN ('shared','dedicated') GROUP BY workspace HAVING count(*)=2;
CREATE TRIGGER guard_product_route BEFORE UPDATE ON product_routes
WHEN NEW.workspace<>OLD.workspace OR NEW.product<>OLD.product OR OLD.state='quarantined'
 OR (OLD.generation>0 AND (NEW.resource IS NOT OLD.resource OR NEW.fingerprint IS NOT OLD.fingerprint))
 OR NOT (
     (NEW.state IN ('draining','quarantined') AND NEW.generation=OLD.generation AND NEW.target IS OLD.target)
     OR (OLD.state='draining' AND NEW.state IN ('dedicated','shared') AND NEW.generation=OLD.generation+1)
 )
 OR EXISTS(SELECT 1 FROM suite_closures WHERE workspace=OLD.workspace AND NEW.state<>'quarantined')
BEGIN SELECT RAISE(ABORT,'Invalid workspace transition'); END;
CREATE TABLE product_schedule (
 workspace TEXT NOT NULL REFERENCES workspaces(id),
 task TEXT NOT NULL CHECK(task IN ('finance','health','recover')),
 due INTEGER NOT NULL, lease INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(workspace,task)
);
CREATE INDEX product_schedule_due ON product_schedule(due,lease);

/* One statement per phase so neither registration nor activation exposes a */
/* half-configured pair to reservation, including on a new installation. */
CREATE VIEW product_switch AS SELECT
 NULL AS phase,NULL AS workspace,NULL AS origin,NULL AS generation,
 NULL AS finance_mode,NULL AS invoice_mode,NULL AS finance_target,NULL AS invoice_target,
 NULL AS ledger,NULL AS invoices,NULL AS finance_hash,NULL AS invoice_hash WHERE 0;
CREATE TRIGGER switch_products INSTEAD OF INSERT ON product_switch BEGIN
 SELECT RAISE(ABORT,'Invalid product switch')
 WHERE NEW.phase NOT IN ('drain','activate') OR NEW.generation<1
 OR EXISTS(SELECT 1 FROM suite_closures WHERE workspace=NEW.workspace);
 INSERT INTO workspaces(id,origin)
 SELECT NEW.workspace,NEW.origin WHERE NEW.phase='drain' AND NEW.generation=1
 ON CONFLICT(id) DO NOTHING;
 SELECT RAISE(ABORT,'Stale workspace or generation')
 WHERE NOT EXISTS(SELECT 1 FROM workspaces WHERE id=NEW.workspace AND origin=NEW.origin)
 OR 2<>(SELECT count(*) FROM product_routes WHERE workspace=NEW.workspace AND generation=NEW.generation-1
   AND (CASE NEW.phase WHEN 'drain' THEN state IN ('dedicated','shared') ELSE state='draining' END));
 UPDATE product_routes SET state='draining' WHERE workspace=NEW.workspace AND NEW.phase='drain';
 SELECT RAISE(ABORT,'Workspace has active scheduled work')
 WHERE NEW.phase='activate' AND EXISTS(SELECT 1 FROM product_schedule WHERE workspace=NEW.workspace AND lease>unixepoch());
 UPDATE product_routes SET
  state=CASE product WHEN 'finance' THEN NEW.finance_mode ELSE NEW.invoice_mode END,
  target=CASE product WHEN 'finance' THEN NEW.finance_target ELSE NEW.invoice_target END,
  resource=CASE product WHEN 'finance' THEN NEW.ledger ELSE NEW.invoices END,
  fingerprint=CASE product WHEN 'finance' THEN NEW.finance_hash ELSE NEW.invoice_hash END,
  generation=NEW.generation
 WHERE workspace=NEW.workspace AND NEW.phase='activate';
 INSERT INTO product_schedule(workspace,task,due)
 SELECT NEW.workspace,'recover',unixepoch() WHERE NEW.phase='activate'
 ON CONFLICT(workspace,task) DO UPDATE SET due=excluded.due,lease=0;
 INSERT INTO product_schedule(workspace,task,due)
 SELECT NEW.workspace,'finance',((unixepoch()-22620)/43200+1)*43200+22620 WHERE NEW.phase='activate'
 ON CONFLICT DO NOTHING;
 INSERT INTO product_schedule(workspace,task,due)
 SELECT NEW.workspace,'health',((unixepoch()-24420)/43200+1)*43200+24420 WHERE NEW.phase='activate'
 ON CONFLICT DO NOTHING;
END;

/* Closure and migration must serialize, even when started by different gateways. */
CREATE TRIGGER defer_closure_during_switch BEFORE INSERT ON suite_closures
 WHEN EXISTS(SELECT 1 FROM product_routes WHERE workspace=NEW.workspace AND state='draining')
 BEGIN SELECT RAISE(ABORT,'Workspace migration in progress'); END;
CREATE TRIGGER quarantine_closed_products AFTER UPDATE OF stage ON suite_closures
 WHEN NEW.stage='complete' AND OLD.stage<>'complete' AND OLD.workspace IS NOT NULL
 BEGIN
  UPDATE product_routes SET state='quarantined' WHERE workspace=OLD.workspace AND state<>'quarantined';
  DELETE FROM product_schedule WHERE workspace=OLD.workspace;
 END;
