-- Downgrade for migrations/L17_0001_brand_assessment.sql, run by the database owner in one transaction
-- before the module folder is removed from the image.
-- It drops only the four tables that migration created and removes only that migration's own ledger row,
-- so the runtime's ledger check matches the image without this module.
BEGIN;
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS l17_assessment_outbox;
DROP TABLE IF EXISTS l17_assessment_history;
DROP TABLE IF EXISTS l17_assessment_receipts;
DROP TABLE IF EXISTS l17_assessment_records;
DELETE FROM migration_ledger WHERE step_id = 'L17.brand-assessment/L17_0001_brand_assessment.sql';
COMMIT;
