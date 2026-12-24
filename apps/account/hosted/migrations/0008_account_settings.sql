-- NULL distinguishes a pre-existing workspace name that has not been read yet
-- from a name the owner has explicitly cleared.
ALTER TABLE customers ADD COLUMN display_name TEXT DEFAULT '';
UPDATE customers SET display_name=NULL WHERE id IN (SELECT owner FROM workspaces);
ALTER TABLE customers ADD COLUMN backup_email TEXT;
ALTER TABLE customers ADD COLUMN backup_phone TEXT;
