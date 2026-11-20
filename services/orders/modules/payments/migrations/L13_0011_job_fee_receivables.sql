CREATE TABLE l13_job_fee_receivables (
 collection_key text PRIMARY KEY,
 order_id uuid NOT NULL,
 quote_id uuid NOT NULL,
 amount_minor bigint NOT NULL CHECK(amount_minor > 0),
 FOREIGN KEY(order_id, quote_id) REFERENCES l13_order_quotes(order_id, quote_id),
 CHECK(collection_key = 'job-fee:' || order_id::text || ':' || quote_id::text)
);

CREATE TRIGGER l13_job_fee_receivable_immutable BEFORE UPDATE OR DELETE ON l13_job_fee_receivables
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();

INSERT INTO l13_job_fee_receivables(collection_key,order_id,quote_id,amount_minor)
 SELECT 'job-fee:' || q.order_id::text || ':' || q.quote_id::text,
        q.order_id, q.quote_id, (q.snapshot->>'seller_commission_minor')::bigint
 FROM l13_order_quotes q JOIN l08_orders o ON o.id=q.order_id
 WHERE o.order_kind IN ('service_job','customization_job')
   AND (q.snapshot->>'seller_commission_minor')::bigint > 0
   AND EXISTS (SELECT 1 FROM l13_money_operations m WHERE m.order_id=q.order_id AND m.kind='refund');
