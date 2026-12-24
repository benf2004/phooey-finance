-- Separate login experiment. Existing customers retain the shared default.
-- A second verified principal can use only a sponsored Budget entitlement.
-- Creating a pair after the sponsor has reserved/used a workspace is
-- intentionally unsupported until a safe household ownership migration exists.
CREATE TABLE suite_budget_logins (
 sponsor TEXT PRIMARY KEY REFERENCES customers(id),
 personal TEXT NOT NULL UNIQUE REFERENCES customers(id),
 budget_audience TEXT NOT NULL,
 portal_audience TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','suspended')),
 created INTEGER NOT NULL DEFAULT(unixepoch()),
 CHECK(sponsor<>personal),
 CHECK(budget_audience<>portal_audience)
);

CREATE TRIGGER prepare_separate_budget BEFORE INSERT ON suite_budget_logins
BEGIN
 SELECT RAISE(ABORT,'Only a new suite can separate its logins')
 WHERE EXISTS(SELECT 1 FROM workspaces WHERE owner=NEW.sponsor)
 OR EXISTS(SELECT 1 FROM budget_households WHERE owner=NEW.sponsor)
 OR EXISTS(SELECT 1 FROM budget_members WHERE person=NEW.sponsor)
 OR EXISTS(SELECT 1 FROM budget_grants WHERE person=NEW.sponsor)
 OR EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.sponsor)
 OR EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.sponsor OR sponsor=NEW.personal)
 OR EXISTS(SELECT 1 FROM customers WHERE id=NEW.sponsor AND
    (pending_free=1 OR stripe_customer IS NOT NULL OR subscription IS NOT NULL OR paid_until<>0 OR gift_until<>0 OR trial_ends_at<>0 OR checkout_id IS NOT NULL OR checkout_attempt IS NOT NULL))
 OR EXISTS(SELECT 1 FROM free_accounts WHERE customer=NEW.sponsor)
 OR EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.sponsor);
 SELECT RAISE(ABORT,'Choose a new, independent Budget identity')
 WHERE EXISTS(SELECT 1 FROM workspaces WHERE owner=NEW.personal)
 OR EXISTS(SELECT 1 FROM budget_households WHERE owner=NEW.personal)
 OR EXISTS(SELECT 1 FROM budget_members WHERE person=NEW.personal)
 OR EXISTS(SELECT 1 FROM budget_grants WHERE person=NEW.personal)
 OR EXISTS(SELECT 1 FROM suite_closures WHERE customer=NEW.personal)
 OR EXISTS(SELECT 1 FROM sessions WHERE customer=NEW.personal)
 OR EXISTS(SELECT 1 FROM free_accounts WHERE customer=NEW.personal)
 OR EXISTS(SELECT 1 FROM account_admins WHERE customer=NEW.personal)
 OR EXISTS(SELECT 1 FROM customers WHERE id=NEW.personal AND
    (pending_free=1 OR stripe_customer IS NOT NULL OR subscription IS NOT NULL OR paid_until<>0 OR gift_until<>0 OR trial_ends_at<>0 OR checkout_id IS NOT NULL OR checkout_attempt IS NOT NULL))
 OR EXISTS(SELECT 1 FROM login_identity_emails e JOIN login_identities i ON i.subject=e.subject
    JOIN customers c ON c.id=NEW.sponsor WHERE i.customer=NEW.personal AND e.email=c.email COLLATE NOCASE)
 OR EXISTS(SELECT 1 FROM customers a JOIN customers b ON a.id=NEW.sponsor AND b.id=NEW.personal WHERE a.email=b.email COLLATE NOCASE);
END;
-- A sponsored identity never gets an independent entitlement or workspace.
CREATE TRIGGER separate_budget_no_workspace BEFORE UPDATE OF owner ON workspaces
WHEN EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.owner)
BEGIN SELECT RAISE(ABORT,'Budget sign-in cannot own a business workspace'); END;
CREATE TRIGGER separate_budget_no_workspace_insert BEFORE INSERT ON workspaces
WHEN EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.owner)
BEGIN SELECT RAISE(ABORT,'Budget sign-in cannot own a business workspace'); END;
CREATE TRIGGER separate_budget_no_admin BEFORE INSERT ON account_admins
WHEN EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.customer)
BEGIN SELECT RAISE(ABORT,'Budget sign-in cannot obtain suite administration'); END;
CREATE TRIGGER separate_budget_no_free BEFORE INSERT ON free_accounts
WHEN EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.customer)
BEGIN SELECT RAISE(ABORT,'Budget sign-in cannot obtain a second plan'); END;
CREATE TRIGGER separate_budget_no_billing BEFORE UPDATE OF stripe_customer,subscription,paid_until,gift_until,trial_ends_at,checkout_id,checkout_attempt ON customers
WHEN EXISTS(SELECT 1 FROM suite_budget_logins WHERE personal=NEW.id)
 AND (NEW.stripe_customer IS NOT NULL OR NEW.subscription IS NOT NULL OR NEW.paid_until<>0 OR NEW.gift_until<>0 OR NEW.trial_ends_at<>0 OR NEW.checkout_id IS NOT NULL OR NEW.checkout_attempt IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'Budget sign-in uses the original suite plan'); END;
-- No business session, API handoff or accidental global portal session may
-- be minted for the alternate identity, even if an entry point is missed.
CREATE TRIGGER separate_budget_session BEFORE INSERT ON sessions
WHEN EXISTS(SELECT 1 FROM suite_budget_logins l WHERE l.personal=NEW.customer
 AND (l.state<>'active' OR NEW.audience NOT IN (l.budget_audience,l.portal_audience)))
BEGIN SELECT RAISE(ABORT,'Sign in through Budget'); END;
CREATE TRIGGER separate_budget_identity_immutable BEFORE UPDATE OF sponsor, personal, budget_audience, portal_audience ON suite_budget_logins
BEGIN SELECT RAISE(ABORT,'Separate login ownership must be reviewed'); END;
CREATE TRIGGER separate_budget_no_delete BEFORE DELETE ON suite_budget_logins
BEGIN SELECT RAISE(ABORT,'Separate login ownership must be reviewed'); END;
-- The legacy suite closure erases data based on a single principal.
-- Fail closed until closure is redesigned for two independent owners.
CREATE TRIGGER separate_budget_no_legacy_closure BEFORE INSERT ON suite_closures
WHEN EXISTS(SELECT 1 FROM suite_budget_logins WHERE sponsor=NEW.customer OR personal=NEW.customer)
BEGIN SELECT RAISE(ABORT,'Separate sign-in closure requires a separate review'); END;
CREATE TRIGGER separate_budget_revoke AFTER UPDATE OF state ON suite_budget_logins WHEN OLD.state<>NEW.state
BEGIN
 UPDATE customers SET security_version=security_version+1 WHERE id=NEW.personal;
 DELETE FROM budget_grants WHERE person=NEW.personal;
END;
CREATE TRIGGER separate_budget_created AFTER INSERT ON suite_budget_logins
BEGIN
 DELETE FROM sessions WHERE customer=NEW.sponsor AND audience=NEW.budget_audience;
END;
CREATE VIEW budget_entitlements AS
 SELECT w.id AS household,w.owner AS sponsor,
   COALESCE(l.personal,w.owner) AS storage_owner,
   CASE WHEN l.sponsor IS NULL THEN w.owner WHEN l.state='active' THEN l.personal ELSE NULL END AS principal,
   c.paid_until,c.complimentary,c.is_admin
 FROM workspaces w JOIN hosted_accounts c ON c.id=w.owner
 LEFT JOIN suite_budget_logins l ON l.sponsor=w.owner;
-- Remember the portal session that minted this personal Budget session.
-- Logging out of Budget revokes only this browser's originating session and
-- any descendants; it never signs out Finance/Invoicer or unrelated devices.
CREATE TABLE suite_budget_session_origins (
 digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE,
 portal_digest TEXT NOT NULL REFERENCES sessions(digest) ON DELETE CASCADE,
 CHECK(digest<>portal_digest)
);
CREATE INDEX suite_budget_origin ON suite_budget_session_origins(portal_digest);
CREATE TRIGGER validate_budget_session_origin BEFORE INSERT ON suite_budget_session_origins
WHEN NOT EXISTS(
 SELECT 1 FROM sessions child JOIN sessions parent ON child.customer=parent.customer
 JOIN suite_budget_logins l ON l.personal=child.customer
 WHERE child.digest=NEW.digest AND parent.digest=NEW.portal_digest
 AND child.audience=l.budget_audience AND parent.audience=l.portal_audience AND l.state='active'
 AND child.expires=parent.expires AND parent.expires>unixepoch())
BEGIN SELECT RAISE(ABORT,'Invalid personal Budget session origin'); END;
CREATE TRIGGER expire_budget_session_children BEFORE DELETE ON sessions
BEGIN
 DELETE FROM sessions WHERE digest IN (SELECT digest FROM suite_budget_session_origins WHERE portal_digest=OLD.digest);
END;
CREATE TRIGGER separate_budget_sponsor_session BEFORE INSERT ON sessions
WHEN EXISTS(SELECT 1 FROM suite_budget_logins l WHERE l.sponsor=NEW.customer
 AND NEW.audience IN (l.budget_audience,l.portal_audience))
BEGIN SELECT RAISE(ABORT,'Use the separate Budget sign-in'); END;
