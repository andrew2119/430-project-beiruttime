-- Removes dealer import while no watch has been imported. Once drafts exist the
-- tables and the private guard stay: switch the module off instead.
DO $$
BEGIN
 IF to_regclass('catalog_dealer_import_serials') IS NOT NULL THEN
   IF EXISTS (SELECT 1 FROM catalog_dealer_import_serials) THEN
     RAISE EXCEPTION 'Imported drafts exist; keep the dealer import tables.';
   END IF;
 END IF;
END;
$$;
DROP TRIGGER IF EXISTS catalog_dealer_import_private_guard ON catalog_listings;
DROP FUNCTION IF EXISTS catalog_dealer_import_private_guard();
DROP TABLE IF EXISTS catalog_dealer_import_serials;
DROP TABLE IF EXISTS catalog_dealer_imports;
DELETE FROM migration_ledger WHERE step_id = 'L20.dealer-import/L20_0001_dealer_import.sql';
