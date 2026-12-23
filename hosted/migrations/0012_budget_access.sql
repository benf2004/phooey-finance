CREATE TABLE IF NOT EXISTS budget_grants(
 id TEXT PRIMARY KEY, household TEXT NOT NULL, person TEXT NOT NULL, client TEXT NOT NULL,
 label TEXT NOT NULL, scopes TEXT NOT NULL, digest TEXT UNIQUE, expires INTEGER NOT NULL,
 last_used INTEGER, created INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX IF NOT EXISTS grants_by_person ON budget_grants(household,person);
CREATE TABLE IF NOT EXISTS budget_clients(id TEXT PRIMARY KEY,label TEXT NOT NULL,redirects TEXT NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()));
CREATE TABLE IF NOT EXISTS budget_codes(
 digest TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES budget_grants(id) ON DELETE CASCADE,
 challenge TEXT NOT NULL, redirect TEXT NOT NULL, resource TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS budget_access_log(
 id INTEGER PRIMARY KEY, household TEXT NOT NULL, person TEXT NOT NULL, label TEXT NOT NULL,
 operation TEXT NOT NULL, occurred INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX IF NOT EXISTS access_log_by_person ON budget_access_log(household,person,occurred);
CREATE TABLE IF NOT EXISTS budget_consent(id TEXT PRIMARY KEY,payload TEXT NOT NULL,expires INTEGER NOT NULL);
