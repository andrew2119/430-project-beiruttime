CREATE TABLE l24_owned_watch_operations (
    operation_id uuid PRIMARY KEY,
    request_id uuid NOT NULL,
    request_revision integer NOT NULL,
    buyer_id uuid NOT NULL,
    sale_order_id uuid NOT NULL REFERENCES l08_orders(id),
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    watch_revision integer NOT NULL,
    receipt_id text NOT NULL,
    source_revision integer NOT NULL,
    command jsonb NOT NULL,
    catalog_ack jsonb,
    rejected boolean NOT NULL DEFAULT false,
    retry_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (request_id,source_revision)
);
CREATE INDEX l24_owned_watch_delivery ON l24_owned_watch_operations(retry_at,operation_id)
 WHERE catalog_ack IS NULL AND NOT rejected;

CREATE TABLE l24_eligibility_watch_fences (
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    binding_hash text NOT NULL,
    held_until timestamptz NOT NULL,
    PRIMARY KEY (watch_id,binding_hash)
);

CREATE FUNCTION l24_reject_fenced_watch_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE watched uuid; bound_order uuid; data jsonb;
BEGIN
    data := CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
    IF TG_TABLE_NAME='l08_watches' THEN
        watched := (data->>'id')::uuid;
    ELSIF TG_TABLE_NAME='l08_orders' THEN
        watched := (data->>'watch_id')::uuid;
    ELSE
        bound_order := (data->>'order_id')::uuid;
        SELECT watch_id INTO watched FROM l08_orders WHERE id=bound_order;
    END IF;
    IF TG_TABLE_NAME<>'l08_watches' THEN
        PERFORM 1 FROM l08_watches WHERE id=watched FOR SHARE;
    END IF;
    IF EXISTS(SELECT 1 FROM l24_eligibility_watch_fences WHERE watch_id=watched AND held_until>clock_timestamp()) THEN
        RAISE EXCEPTION 'Current eligibility watch fence' USING ERRCODE='55P03';
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER l24_eligibility_watch_fence BEFORE UPDATE OR DELETE ON l08_watches
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_eligibility_watch_order_fence BEFORE INSERT OR UPDATE OR DELETE ON l08_orders
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_eligibility_watch_custody_fence BEFORE INSERT OR UPDATE OR DELETE ON l24_custody_records
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_eligibility_watch_money_fence BEFORE INSERT OR UPDATE OR DELETE ON l13_money_operations
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_eligibility_watch_dispute_fence BEFORE INSERT OR UPDATE OR DELETE ON l13_dispute_hold_receipts
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
CREATE TRIGGER l24_eligibility_watch_reconciliation_fence BEFORE INSERT OR UPDATE OR DELETE ON l13_money_reconciliations
 FOR EACH ROW EXECUTE FUNCTION l24_reject_fenced_watch_change();
