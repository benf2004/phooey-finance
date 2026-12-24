-- Existing accounts and unclaimed invitations may not have a business name.
ALTER TABLE customers ADD COLUMN business_name TEXT;
