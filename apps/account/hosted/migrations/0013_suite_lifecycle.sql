-- The control plane outlives Finance, Invoicer and Budget recovery points.
ALTER TABLE customers ADD COLUMN gift_until INTEGER NOT NULL DEFAULT 0;
CREATE TABLE suite_closures (
 customer TEXT PRIMARY KEY REFERENCES customers(id),
 receipt TEXT UNIQUE,
 workspace TEXT,
 household TEXT,
 started INTEGER NOT NULL DEFAULT (unixepoch()),
 finished INTEGER,
 stage TEXT NOT NULL DEFAULT 'billing'
   CHECK(stage IN ('billing','workspace','identity','budget','complete')),
 lease INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX closure_pending ON suite_closures(stage,lease);
CREATE TRIGGER deny_closed_session BEFORE INSERT ON sessions
 WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.customer)
 BEGIN SELECT RAISE(ABORT,'Account closure in progress'); END;
CREATE TRIGGER deny_closed_access BEFORE UPDATE OF paid_until ON customers
 WHEN NEW.paid_until>0 AND EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.id)
 BEGIN SELECT RAISE(ABORT,'Account closure in progress'); END;
CREATE TRIGGER deny_closed_workspace BEFORE UPDATE OF owner ON workspaces
 WHEN NEW.owner IS NOT OLD.owner AND EXISTS(SELECT 1 FROM suite_closures WHERE customer=OLD.owner)
 BEGIN SELECT RAISE(ABORT,'Retired workspace'); END;
CREATE TRIGGER deny_closed_free_grant BEFORE INSERT ON free_accounts
 WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.customer)
 BEGIN SELECT RAISE(ABORT,'Account closure in progress'); END;
CREATE TRIGGER deny_closed_admin BEFORE INSERT ON account_admins
 WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.customer)
 BEGIN SELECT RAISE(ABORT,'Account closure in progress'); END;
CREATE TRIGGER start_suite_closure AFTER INSERT ON suite_closures
BEGIN
 UPDATE customers SET security_version=security_version+1, billing_revision=billing_revision+1,
   paid_until=0, trial_ends_at=0, gift_until=0 WHERE id=NEW.customer;
 DELETE FROM free_accounts WHERE customer=NEW.customer;
 DELETE FROM account_admins WHERE customer=NEW.customer;
 DELETE FROM mcp_routes WHERE workspace=NEW.workspace;
 DELETE FROM budget_grants WHERE person=NEW.customer OR household=NEW.household;
 DELETE FROM budget_access_log WHERE household=NEW.household;
 UPDATE budget_access_log SET person='closed',label='Closed account' WHERE person=NEW.customer;
 DELETE FROM budget_invites WHERE household=NEW.household;
 DELETE FROM budget_members WHERE person=NEW.customer OR household=NEW.household;
 UPDATE budget_households SET state='deleting' WHERE id=NEW.household AND owner=NEW.customer AND state='active';
END;

CREATE TABLE suite_gifts (
 id TEXT PRIMARY KEY,
 buyer TEXT REFERENCES customers(id),
 created INTEGER NOT NULL DEFAULT(unixepoch()),
 checkout TEXT UNIQUE,
 payment TEXT UNIQUE,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','expired','paid','claimed')),
 digest TEXT UNIQUE,
 recipient TEXT REFERENCES customers(id),
 claimed INTEGER
);
CREATE UNIQUE INDEX gift_attempt ON suite_gifts(buyer) WHERE state='pending';
CREATE INDEX gifts_by_buyer ON suite_gifts(buyer,created);
-- A single conditional update claims a paid checkout and applies exactly one
-- extension. Repeat webhook deliveries never execute this trigger.
CREATE TRIGGER apply_suite_gift AFTER UPDATE OF state ON suite_gifts
WHEN OLD.state='paid' AND NEW.state='claimed'
BEGIN
 SELECT RAISE(ABORT,'Missing gift entitlement') WHERE NEW.recipient IS NULL OR NEW.payment IS NULL;
 UPDATE customers SET
   paid_until=MAX(unixepoch(),paid_until,gift_until)+31536000,
   gift_until=MAX(unixepoch(),paid_until,gift_until)+31536000,
   billing_revision=billing_revision+1
   WHERE id=NEW.recipient;
END;
CREATE TRIGGER prevent_gift_reuse BEFORE UPDATE OF state ON suite_gifts
WHEN OLD.state='claimed' AND NEW.state<>'claimed'
BEGIN SELECT RAISE(ABORT,'Gift already redeemed'); END;
