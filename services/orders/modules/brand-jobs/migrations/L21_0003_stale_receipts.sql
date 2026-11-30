CREATE TABLE l21_brand_job_stale_receipts (
 operation_id text PRIMARY KEY REFERENCES l21_brand_job_recovery(operation_id),
 receipt jsonb NOT NULL
);
CREATE TRIGGER l21_brand_job_stale_receipt_immutable BEFORE UPDATE OR DELETE ON l21_brand_job_stale_receipts
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
