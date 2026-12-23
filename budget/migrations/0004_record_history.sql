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
CREATE TABLE budget_approvals(
 id TEXT PRIMARY KEY, grant_id TEXT NOT NULL, person TEXT NOT NULL, revision INTEGER NOT NULL,
 fingerprint TEXT NOT NULL, payload TEXT NOT NULL, expires INTEGER NOT NULL, approved INTEGER
);
CREATE TABLE budget_generation(singleton INTEGER PRIMARY KEY CHECK(singleton=1), generation INTEGER NOT NULL DEFAULT 1,schema_version INTEGER NOT NULL DEFAULT 4);
INSERT INTO budget_generation(singleton) VALUES(1);
CREATE TABLE budget_changes(
 revision INTEGER NOT NULL, collection TEXT NOT NULL, record_id TEXT NOT NULL,
 generation INTEGER NOT NULL, prior TEXT, result TEXT, PRIMARY KEY(revision,collection,record_id)
);
CREATE INDEX budget_change_lookup ON budget_changes(collection,record_id,revision);
CREATE INDEX budget_date ON budget_records(json_extract(body,'$.date')) WHERE collection='transactions';
CREATE TABLE budget_cleanup(path TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS budget_consent(id TEXT PRIMARY KEY,payload TEXT NOT NULL,expires INTEGER NOT NULL);
