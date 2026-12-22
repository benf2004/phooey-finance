-- A provider address is descriptive. Only the subject in login_identities grants access.
CREATE INDEX login_identities_owner ON login_identities(customer);
CREATE TABLE login_identity_emails (
  subject TEXT PRIMARY KEY REFERENCES login_identities(subject) ON UPDATE CASCADE ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE
);
CREATE INDEX login_identity_address ON login_identity_emails(email);

-- An older social account may have changed its contact address when adding
-- a password. In that case wait for the provider to supply the address again.
INSERT INTO login_identity_emails(subject,email)
SELECT i.subject,c.email FROM customers c JOIN login_identities i ON i.subject=c.subject AND i.customer=c.id
WHERE c.pending_free=0 AND (i.subject GLOB 'melody:*' OR NOT EXISTS(
  SELECT 1 FROM login_identities l WHERE l.customer=c.id AND l.subject GLOB 'melody:*'
));

-- customers.subject is also a legacy sign-in lookup. Retire that alias when
-- removing the original login, including when the only remaining key is a passkey.
CREATE TRIGGER unlink_social AFTER DELETE ON login_identities
WHEN OLD.subject GLOB 'https://accounts.google.com|*' OR OLD.subject GLOB 'https://appleid.apple.com|*'
BEGIN
  UPDATE customers SET security_version=security_version+1,
    subject=CASE WHEN subject=OLD.subject THEN 'unlinked:' || id ELSE subject END
    WHERE id=OLD.customer;
END;
