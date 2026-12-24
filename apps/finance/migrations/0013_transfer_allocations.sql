/* Signed minor units for manual allocations. NULL denotes an ordinary pair. */
ALTER TABLE transfer_links ADD COLUMN allocated INTEGER CHECK(allocated <> 0);

/* A partial link creates exactly two ledger splits on a previously unsplit row.
   Remove them while the row is still linked, including during account removal.
   The existing match_state_changed trigger restores its original classification. */
CREATE TRIGGER clear_transfer_allocations BEFORE UPDATE OF transfer_id ON transactions
WHEN OLD.transfer_id IS NOT NULL AND NEW.transfer_id IS NULL
  AND EXISTS(SELECT 1 FROM transfer_links WHERE transaction_id=OLD.id AND allocated IS NOT NULL)
BEGIN
  DELETE FROM splits WHERE transaction_id=OLD.id;
END;
