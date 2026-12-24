-- Administrative deletion is identity-only: the account must never leave
-- behind a workspace, household, billing obligation or dependent principal.
-- Keep the existing durable closure tombstone and record who authorized it.
ALTER TABLE suite_closures ADD COLUMN admin_actor TEXT REFERENCES customers(id);

CREATE VIEW admin_deletion_eligibility AS
 SELECT c.id, CASE
  WHEN EXISTS(SELECT 1 FROM suite_closures sc WHERE sc.customer=c.id) THEN 'closing'
  WHEN EXISTS(SELECT 1 FROM account_admins a WHERE a.customer=c.id) THEN 'administrator'
  WHEN EXISTS(SELECT 1 FROM workspaces w WHERE w.owner=c.id) THEN 'workspace'
  WHEN EXISTS(SELECT 1 FROM budget_households h WHERE h.owner=c.id)
    OR EXISTS(SELECT 1 FROM budget_members m WHERE m.person=c.id)
    OR EXISTS(SELECT 1 FROM budget_grants g WHERE g.person=c.id) THEN 'budget'
  WHEN EXISTS(SELECT 1 FROM suite_budget_logins l WHERE l.sponsor=c.id OR l.personal=c.id)
    OR EXISTS(SELECT 1 FROM suite_budget_invites i WHERE i.sponsor=c.id)
    OR EXISTS(SELECT 1 FROM suite_budget_email_changes ch WHERE ch.personal=c.id)
    OR EXISTS(SELECT 1 FROM retired_budget_login_subjects r WHERE r.personal=c.id) THEN 'separate'
  WHEN c.stripe_customer IS NOT NULL OR c.subscription IS NOT NULL
    OR c.checkout_id IS NOT NULL OR c.checkout_attempt IS NOT NULL
    OR c.paid_until<>0 OR c.trial_ends_at<>0 OR c.gift_until<>0
    OR EXISTS(SELECT 1 FROM suite_gifts g WHERE g.buyer=c.id OR g.recipient=c.id) THEN 'billing'
  WHEN EXISTS(SELECT 1 FROM free_accounts f WHERE f.granted_by=c.id) THEN 'granted'
  ELSE NULL END AS blocker
 FROM customers c;

-- The admin route inserts this closure at the identity stage so that even
-- if a future operator retries it, it never invokes ledger erasure or Stripe.
CREATE TRIGGER guard_admin_account_deletion BEFORE INSERT ON suite_closures
WHEN NEW.admin_actor IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'Administrative deletion requires a different administrator')
 WHERE NEW.admin_actor=NEW.customer
 OR NOT EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.admin_actor);
 SELECT RAISE(ABORT,'Administrative deletion requires an unassigned account')
 WHERE NEW.stage<>'identity' OR NEW.workspace IS NOT NULL OR NEW.household IS NOT NULL
 OR NOT EXISTS(SELECT 1 FROM admin_deletion_eligibility WHERE id=NEW.customer AND blocker IS NULL);
END;

-- A checkout may have read the account before deletion revoked its session.
-- Prevent a concurrent or delayed reservation from assigning a new slot.
CREATE TRIGGER deny_admin_closed_workspace_insert BEFORE INSERT ON workspaces
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.owner AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_workspace_update BEFORE UPDATE OF owner ON workspaces
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.owner AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_household_insert BEFORE INSERT ON budget_households
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.owner AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_household_update BEFORE UPDATE OF owner ON budget_households
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.owner AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_member BEFORE INSERT ON budget_members
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.person AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_budget_grant BEFORE INSERT ON budget_grants
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.person AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_gift_insert BEFORE INSERT ON suite_gifts
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer IN (NEW.buyer,NEW.recipient) AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_gift_update BEFORE UPDATE OF buyer,recipient ON suite_gifts
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer IN (NEW.buyer,NEW.recipient) AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
CREATE TRIGGER deny_admin_closed_invite BEFORE INSERT ON suite_budget_invites
WHEN EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.sponsor AND admin_actor IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Account deletion in progress'); END;
