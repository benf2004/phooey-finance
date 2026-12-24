-- Pending setup is neither a Budget principal nor an entitlement. Until it
-- resolves, we refuse allocating a slot rather than activate shared Budget.
CREATE TABLE suite_budget_invites (
 sponsor TEXT PRIMARY KEY REFERENCES customers(id),
 email TEXT NOT NULL COLLATE NOCASE,
 digest TEXT NOT NULL UNIQUE,
 expires INTEGER NOT NULL,
 sponsor_version INTEGER NOT NULL
);
CREATE TRIGGER budget_invite_no_allocation BEFORE UPDATE OF owner ON workspaces
WHEN NEW.owner IS NOT NULL AND NEW.owner IS NOT OLD.owner AND EXISTS(
 SELECT 1 FROM suite_budget_invites WHERE sponsor=NEW.owner)
BEGIN SELECT RAISE(ABORT,'Finish or cancel the Budget invitation first'); END;
CREATE TRIGGER budget_invite_no_allocation_insert BEFORE INSERT ON workspaces
WHEN EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=NEW.owner)
BEGIN SELECT RAISE(ABORT,'Finish or cancel the Budget invitation first'); END;
-- Keep legacy pair creation from bypassing or replacing a pending invite.
CREATE TRIGGER budget_invite_pair_requires_consumption BEFORE INSERT ON suite_budget_logins
WHEN EXISTS(SELECT 1 FROM suite_budget_invites WHERE sponsor=NEW.sponsor)
BEGIN SELECT RAISE(ABORT,'Finish the Budget invitation first'); END;
