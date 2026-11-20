CREATE TABLE l24_job_fee_receipts (
    operation_id uuid PRIMARY KEY REFERENCES l13_money_operations(id),
    custody_operation_id text NOT NULL REFERENCES l24_custody_origins(operation_id),
    custody_revision integer NOT NULL CHECK (custody_revision > 0)
);
CREATE TRIGGER l24_job_fee_receipt_immutable BEFORE UPDATE OR DELETE ON l24_job_fee_receipts
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();

-- A job intake identifies the handoff into the paid job scope. Bind it when
-- both producer records exist, regardless of which transaction commits first.
CREATE FUNCTION l24_bind_job_fee_receipt(selected_order uuid) RETURNS void LANGUAGE sql AS $$
    INSERT INTO l24_job_fee_receipts(operation_id,custody_operation_id,custody_revision)
    SELECT m.id, intake.operation_id, intake.revision
    FROM l13_money_operations m
    JOIN l13_movement_origins p ON p.operation_id=m.id AND p.operation_revision=m.revision
    JOIN LATERAL (
        SELECT c.operation_id,c.revision
        FROM l24_custody_operations c JOIN l24_custody_origins o USING (operation_id)
        WHERE c.order_id=m.order_id::text AND c.request::jsonb->>'action'='job_intake'
          AND c.result::jsonb @> jsonb_build_object(
              'operation_id', c.operation_id, 'receipt_id', c.operation_id,
              'job_intake_receipt_id', c.operation_id, 'revision', c.revision,
              'state', 'job_received', 'held', false,
              'watch_id', m.request->'watch_id', 'quote_id', m.request->'quote_id',
              'quote_revision', m.request->'quote_revision')
          AND c.result::jsonb->>'last_receipt_at' IS NOT NULL
          AND c.result::jsonb->>'to_actor'=c.result::jsonb->>'custodian'
          AND c.result::jsonb->>'from_actor'<>c.result::jsonb->>'to_actor'
        ORDER BY c.revision LIMIT 1
    ) intake ON true
    WHERE m.kind='job_fee' AND m.state='confirmed' AND m.order_id=selected_order
    ON CONFLICT(operation_id) DO NOTHING
$$;

CREATE FUNCTION l24_bind_job_fee_on_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM l24_bind_job_fee_receipt(m.order_id)
      FROM l13_money_operations m WHERE m.id=NEW.operation_id AND m.kind='job_fee';
    RETURN NEW;
END;
$$;

CREATE FUNCTION l24_bind_job_fee_on_intake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM l24_bind_job_fee_receipt(c.order_id::uuid)
      FROM l24_custody_operations c
      WHERE c.operation_id=NEW.operation_id AND c.request::jsonb->>'action'='job_intake';
    RETURN NEW;
END;
$$;

CREATE TRIGGER l24_job_fee_confirmation AFTER INSERT ON l13_movement_origins
 FOR EACH ROW EXECUTE FUNCTION l24_bind_job_fee_on_confirmation();
CREATE TRIGGER l24_job_fee_intake AFTER INSERT ON l24_custody_origins
 FOR EACH ROW EXECUTE FUNCTION l24_bind_job_fee_on_intake();

SELECT l24_bind_job_fee_receipt(order_id)
FROM (SELECT DISTINCT order_id FROM l13_money_operations WHERE kind='job_fee' AND state='confirmed') orders;
