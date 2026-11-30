-- Downgrade of L18_0001_listing_questions.sql: removes only the tables it created and its own ledger row.
-- Run once with the database owner, in one transaction: psql -1 -v ON_ERROR_STOP=1 -f L18_0001_listing_questions.down.sql
DROP TABLE l18_question_outbox, l18_question_audit, l18_question_appeals, l18_question_reports, l18_question_receipts, l18_questions;
DELETE FROM migration_ledger WHERE step_id = 'L18.listing-questions/L18_0001_listing_questions.sql';
