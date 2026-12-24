ALTER TABLE budget_connection ADD COLUMN sync_hours TEXT NOT NULL DEFAULT '[6,18]';
ALTER TABLE budget_connection ADD COLUMN last_active INTEGER NOT NULL DEFAULT 0;
-- Give existing connections one week to record their first owner visit.
UPDATE budget_connection SET last_active=unixepoch();
