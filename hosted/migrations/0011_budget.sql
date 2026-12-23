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
