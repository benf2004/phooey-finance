/* Only hosted Budget uses leased queue dispatch. next_sync doubles as
   the retry deadline while a dispatch or execution token is outstanding. */
ALTER TABLE budget_households ADD COLUMN schedule_token TEXT;
CREATE TRIGGER clear_budget_dispatch AFTER UPDATE OF state,owner ON budget_households
 WHEN NEW.schedule_token IS NOT NULL AND
  (NEW.state<>'active' OR NEW.owner IS NOT OLD.owner)
 BEGIN
  UPDATE budget_households SET schedule_token=NULL WHERE id=NEW.id;
 END;
