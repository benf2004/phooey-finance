/* Only the hosted provisioning tool supplies this identity, never the runtime. */
CREATE TABLE product_identity (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 product TEXT NOT NULL CHECK(product='invoicer'),
 workspace TEXT NOT NULL,
 resource TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version=1)
);
CREATE TRIGGER preserve_product_identity BEFORE UPDATE ON product_identity
 WHEN NEW.workspace<>OLD.workspace OR NEW.resource<>OLD.resource
 BEGIN SELECT RAISE(ABORT,'Conflicting product identity'); END;
