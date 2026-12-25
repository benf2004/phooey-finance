-- Existing paid terms, trials and gifts were sold as the full suite.
ALTER TABLE customers ADD COLUMN plan TEXT NOT NULL DEFAULT 'bundle'
  CHECK(plan IN ('budget','finance','bundle'));
ALTER TABLE customers ADD COLUMN checkout_plan TEXT
  CHECK(checkout_plan IN ('budget','finance','bundle'));
ALTER TABLE customers ADD COLUMN gift_from INTEGER NOT NULL DEFAULT 0;

-- A stacked gift begins after the existing term. A second code must not
-- postpone the start of an already granted gift.
CREATE TRIGGER suite_gift_start AFTER UPDATE OF gift_until ON customers
WHEN NEW.gift_until > OLD.gift_until AND OLD.gift_until <= unixepoch()
BEGIN
  UPDATE customers SET gift_from=MAX(unixepoch(),OLD.paid_until) WHERE id=NEW.id;
END;

DROP VIEW budget_entitlements;
DROP VIEW hosted_accounts;
CREATE VIEW hosted_accounts AS
  SELECT c.*, EXISTS(SELECT 1 FROM account_admins a WHERE a.customer=c.id) AS is_admin,
    EXISTS(SELECT 1 FROM free_accounts f WHERE f.customer=c.id) AS complimentary,
    CASE WHEN plan IN ('finance','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END AS finance_until,
    CASE WHEN plan IN ('budget','bundle') THEN paid_until
         WHEN gift_from<=unixepoch() THEN gift_until ELSE 0 END AS budget_until
  FROM customers c;

-- Keep the storage mapping even when access lapses. All household reads,
-- activation, member access and sync use this product-specific term.
CREATE VIEW budget_entitlements AS
 SELECT w.id AS household,w.owner AS sponsor,
   COALESCE(l.personal,w.owner) AS storage_owner,
   CASE WHEN l.sponsor IS NULL THEN w.owner WHEN l.state='active' THEN l.personal ELSE NULL END AS principal,
   c.budget_until AS paid_until,c.complimentary,c.is_admin
 FROM workspaces w JOIN hosted_accounts c ON c.id=w.owner
 LEFT JOIN suite_budget_logins l ON l.sponsor=w.owner;
