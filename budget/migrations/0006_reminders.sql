CREATE TABLE budget_notifications (
 person TEXT PRIMARY KEY, topics TEXT NOT NULL,
 enabled_at INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE budget_deliveries (
 person TEXT NOT NULL, event TEXT NOT NULL, sent INTEGER NOT NULL DEFAULT(unixepoch()),
 PRIMARY KEY(person,event)
);
CREATE TABLE budget_events (
 id TEXT PRIMARY KEY, topic TEXT NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch())
);
