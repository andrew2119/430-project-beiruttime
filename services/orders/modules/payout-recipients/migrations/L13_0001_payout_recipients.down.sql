-- Downgrade of L13_0001_payout_recipients.sql: removes only the tables it created and its own ledger row.
-- Run once with the database owner, in one transaction: psql -1 -v ON_ERROR_STOP=1 -f L13_0001_payout_recipients.down.sql
DROP TABLE l13_payout_recipient_audit, l13_payout_recipient_versions;
DELETE FROM migration_ledger WHERE step_id = 'L13.payout-recipients/L13_0001_payout_recipients.sql';
