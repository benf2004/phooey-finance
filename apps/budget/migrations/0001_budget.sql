CREATE TABLE IF NOT EXISTS budget_households (
 id TEXT PRIMARY KEY, owner TEXT UNIQUE, label TEXT NOT NULL DEFAULT 'My household',
 binding TEXT UNIQUE NOT NULL, state TEXT NOT NULL CHECK (state IN ('ready','active','deleting','retired')),
 next_sync INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS budget_due ON budget_households(state,next_sync);
CREATE TABLE IF NOT EXISTS budget_members (
 household TEXT REFERENCES budget_households(id) ON DELETE CASCADE,
 person TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
 credential TEXT UNIQUE, PRIMARY KEY(household,person)
);
CREATE INDEX IF NOT EXISTS budget_member_by_user ON budget_members(person);
CREATE TABLE IF NOT EXISTS budget_invites (
 digest TEXT PRIMARY KEY, household TEXT NOT NULL REFERENCES budget_households(id) ON DELETE CASCADE,
 recipient TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('editor','viewer')), expires INTEGER NOT NULL
);
CREATE TABLE budget_sessions (digest TEXT PRIMARY KEY, person TEXT NOT NULL, expires INTEGER NOT NULL, fingerprint TEXT NOT NULL);
CREATE TABLE budget_attempts (bucket TEXT PRIMARY KEY, expires INTEGER NOT NULL, attempts INTEGER NOT NULL);
-- An independently seeded immutable marker detects stale or swapped bindings.
CREATE TABLE budget_identity (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), household TEXT NOT NULL UNIQUE, version INTEGER NOT NULL DEFAULT 1
);
CREATE TRIGGER budget_immutable BEFORE UPDATE OF household ON budget_identity BEGIN SELECT RAISE(ABORT,'Household identity is immutable'); END;
CREATE TABLE budget_settings (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)));
CREATE TABLE budget_commits (
 revision INTEGER PRIMARY KEY CHECK(revision>0), actor TEXT NOT NULL, request_key TEXT UNIQUE, fingerprint TEXT,
 action TEXT NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE budget_records (
 collection TEXT NOT NULL, record_id TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body)),
 PRIMARY KEY(collection,record_id)
);
CREATE INDEX budget_posted ON budget_records(json_extract(body,'$.accountId'),json_extract(body,'$.date')) WHERE collection='transactions';
CREATE INDEX budget_category ON budget_records(json_extract(body,'$.categoryId'),json_extract(body,'$.date')) WHERE collection='transactions';
CREATE UNIQUE INDEX budget_provider ON budget_records(json_extract(body,'$.accountId'),json_extract(body,'$.providerId')) WHERE collection='transactions' AND json_extract(body,'$.providerId') IS NOT NULL;
