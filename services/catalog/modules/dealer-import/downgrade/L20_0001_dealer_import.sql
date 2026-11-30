-- Removes dealer import while no watch has been imported. Once drafts exist the
-- tables and the private guard stay: switch the module off instead.
-- One block, so the tables are locked from the check until they are gone. It
-- takes the migration runner's lock, then the tables in the order publishing and
-- importing take them: listings first.
DO $$
BEGIN
 PERFORM pg_advisory_xact_lock(1920261104);
 IF to_regclass('catalog_listings') IS NOT NULL THEN
   LOCK TABLE catalog_listings IN ACCESS EXCLUSIVE MODE;
 END IF;
 IF to_regclass('catalog_dealer_imports') IS NOT NULL THEN
   LOCK TABLE catalog_dealer_imports IN ACCESS EXCLUSIVE MODE;
 END IF;
 IF to_regclass('catalog_dealer_import_serials') IS NOT NULL THEN
   LOCK TABLE catalog_dealer_import_serials IN ACCESS EXCLUSIVE MODE;
   IF EXISTS (SELECT 1 FROM catalog_dealer_import_serials) THEN
     RAISE EXCEPTION 'Imported drafts exist; keep the dealer import tables.';
   END IF;
 END IF;
 DROP TRIGGER IF EXISTS catalog_dealer_import_private_guard ON catalog_listings;
 DROP FUNCTION IF EXISTS catalog_dealer_import_private_guard();
 DROP TABLE IF EXISTS catalog_dealer_import_serials;
 DROP TABLE IF EXISTS catalog_dealer_imports;
 DELETE FROM migration_ledger WHERE step_id = 'L20.dealer-import/L20_0001_dealer_import.sql';
END;
$$;
