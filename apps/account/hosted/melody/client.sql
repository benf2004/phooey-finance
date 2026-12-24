-- Google and Apple accounts can share this address. Only one non-social
-- identity may own it, even if signup races a verified change.
CREATE UNIQUE INDEX IF NOT EXISTS finance_password_email ON "user"(email COLLATE NOCASE)
WHERE "deletedAt" IS NULL AND "socialAccountId" IS NULL;

-- Expose the two signup fields only through authenticated userinfo.
INSERT INTO user_attribute (name, "includeInSignUpForm", "requiredInSignUpForm", "includeInUserInfo")
VALUES ('displayName', 1, 1, 1), ('businessName', 1, 0, 1)
ON CONFLICT(name) WHERE "deletedAt" IS NULL DO UPDATE SET
  "includeInSignUpForm"=1, "requiredInSignUpForm"=excluded."requiredInSignUpForm", "includeInUserInfo"=1;

-- One row per send, including failed deliveries, for rolling rate limits.
-- No raw email, IP address, signup token, code or password is stored here.
CREATE TABLE IF NOT EXISTS finance_signup (
  id INTEGER PRIMARY KEY,
  sent INTEGER NOT NULL DEFAULT (unixepoch()),
  address TEXT NOT NULL,
  ip TEXT NOT NULL,
  binding TEXT NOT NULL,
  challenge TEXT NOT NULL UNIQUE,
  proof TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  -- 0 awaits a code, 1 awaits a verified ticket, 2 is complete.
  consumed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS finance_signup_sent ON finance_signup(sent);
CREATE INDEX IF NOT EXISTS finance_signup_address ON finance_signup(address, sent);
CREATE INDEX IF NOT EXISTS finance_signup_ip ON finance_signup(ip, sent);
CREATE INDEX IF NOT EXISTS finance_signup_binding ON finance_signup(binding, id);

-- This public PKCE client can read a profile; it has no administrative grants.
INSERT INTO app (name, type, "redirectUris", "clientId", secret)
SELECT 'phooey! finance', 'spa', 'https://finance.phooey.foo/cloud/callback',
       'phooey-finance', lower(hex(randomblob(32)))
WHERE NOT EXISTS (SELECT 1 FROM app WHERE "clientId" = 'phooey-finance');

INSERT INTO app_scope ("appId", "scopeId")
SELECT a.id, s.id FROM app a JOIN scope s ON s.name IN ('openid', 'profile')
WHERE a."clientId" = 'phooey-finance' AND a."deletedAt" IS NULL AND s."deletedAt" IS NULL
AND NOT EXISTS (SELECT 1 FROM app_scope g WHERE g."appId" = a.id
  AND g."scopeId" = s.id AND g."deletedAt" IS NULL);
