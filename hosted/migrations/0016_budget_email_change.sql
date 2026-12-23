-- A login replacement is authorized by the *current personal* principal.
-- Its immutable customer ID, household, sponsor, slot and plan are unchanged.
CREATE TABLE suite_budget_email_changes(
 personal TEXT PRIMARY KEY REFERENCES customers(id),
 old_subject TEXT NOT NULL,
 old_email TEXT NOT NULL COLLATE NOCASE,
 owner_version INTEGER NOT NULL,
 new_email TEXT NOT NULL COLLATE NOCASE,
 digest TEXT NOT NULL UNIQUE,
 expires INTEGER NOT NULL,
 confirmed_subject TEXT,
 CHECK(old_email<>new_email COLLATE NOCASE)
);
-- Retired credential subjects cannot silently recreate/relink the old identity.
CREATE TABLE retired_budget_login_subjects(
 subject TEXT PRIMARY KEY,
 personal TEXT NOT NULL REFERENCES customers(id),
 retired INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TRIGGER retired_budget_identity_insert BEFORE INSERT ON login_identities
WHEN EXISTS(SELECT 1 FROM retired_budget_login_subjects WHERE subject=NEW.subject)
BEGIN SELECT RAISE(ABORT,'This Budget sign-in was replaced'); END;
CREATE TRIGGER retired_budget_identity_update BEFORE UPDATE OF subject ON login_identities
WHEN NEW.subject<>OLD.subject AND EXISTS(SELECT 1 FROM retired_budget_login_subjects WHERE subject=NEW.subject)
BEGIN SELECT RAISE(ABORT,'This Budget sign-in was replaced'); END;
CREATE TRIGGER check_budget_email_confirmation BEFORE UPDATE OF confirmed_subject ON suite_budget_email_changes
WHEN NEW.confirmed_subject IS NOT NULL
BEGIN
 SELECT RAISE(ABORT,'Budget sign-in changed; start again') WHERE
  OLD.confirmed_subject IS NOT NULL OR OLD.expires<=unixepoch()
  OR NOT EXISTS(SELECT 1 FROM customers c JOIN suite_budget_logins l ON l.personal=c.id
    WHERE c.id=OLD.personal AND c.subject=OLD.old_subject AND c.security_version=OLD.owner_version
      AND c.email=OLD.old_email COLLATE NOCASE AND l.state='active')
  OR NOT EXISTS(SELECT 1 FROM login_identities WHERE customer=OLD.personal AND subject=OLD.old_subject)
  OR (SELECT count(*) FROM login_identities WHERE customer=OLD.personal)<>1
  OR EXISTS(SELECT 1 FROM customers WHERE id<>OLD.personal AND (subject=NEW.confirmed_subject OR email=OLD.new_email COLLATE NOCASE))
  OR EXISTS(SELECT 1 FROM login_identities WHERE customer<>OLD.personal AND subject=NEW.confirmed_subject)
  OR EXISTS(SELECT 1 FROM login_identity_emails e JOIN login_identities i ON i.subject=e.subject
    WHERE i.customer<>OLD.personal AND e.email=OLD.new_email COLLATE NOCASE)
  OR EXISTS(SELECT 1 FROM retired_budget_login_subjects WHERE subject=NEW.confirmed_subject);
END;
-- One statement commits all principal/credential changes. Any constraint
-- failure rolls back the entire change. No ledger rows are touched.
CREATE TRIGGER apply_budget_email_confirmation AFTER UPDATE OF confirmed_subject ON suite_budget_email_changes
WHEN NEW.confirmed_subject IS NOT NULL
BEGIN
 INSERT INTO retired_budget_login_subjects(subject,personal)
   SELECT OLD.old_subject,OLD.personal WHERE OLD.old_subject<>NEW.confirmed_subject;
 UPDATE login_identities SET subject=NEW.confirmed_subject
   WHERE customer=OLD.personal AND subject=OLD.old_subject;
 INSERT INTO login_identity_emails(subject,email) VALUES(NEW.confirmed_subject,OLD.new_email)
   ON CONFLICT(subject) DO UPDATE SET email=excluded.email;
 UPDATE customers SET subject=NEW.confirmed_subject,email=OLD.new_email,
   security_version=security_version+1,
   backup_email=CASE WHEN backup_email=OLD.new_email COLLATE NOCASE THEN NULL ELSE backup_email END
   WHERE id=OLD.personal;
 DELETE FROM budget_grants WHERE person=OLD.personal;
 DELETE FROM suite_budget_email_changes WHERE personal=OLD.personal;
END;
