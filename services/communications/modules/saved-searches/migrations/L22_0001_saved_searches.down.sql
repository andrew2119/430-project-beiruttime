-- Downgrade of L22_0001_saved_searches.sql: removes only the four tables it created and its own ledger row.
-- Run once with the database owner, in one transaction:
-- psql -1 -v ON_ERROR_STOP=1 -f L22_0001_saved_searches.down.sql
SELECT pg_advisory_xact_lock(1920261104);
DROP TABLE IF EXISTS l22_match_notices, l22_match_deliveries, l22_search_operations, l22_saved_searches;
DELETE FROM migration_ledger WHERE step_id = 'L22.saved-searches/L22_0001_saved_searches.sql';
