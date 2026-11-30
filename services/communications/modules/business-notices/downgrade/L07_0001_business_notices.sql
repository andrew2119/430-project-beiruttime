-- Downgrade for migrations/L07_0001_business_notices.sql, run by the database owner in one transaction
-- before the module folder is removed from the image.
-- It drops only the two tables that migration created and removes only that migration's own ledger row,
-- so the runtime's ledger check matches the image without this module.
BEGIN;
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS l07_business_notice_operations;
DROP TABLE IF EXISTS l07_business_notices;
DELETE FROM migration_ledger WHERE step_id = 'L07.business-notices/L07_0001_business_notices.sql';
COMMIT;
