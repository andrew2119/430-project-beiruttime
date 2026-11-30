ALTER TABLE l24_service_work_holds ADD COLUMN hold_kind text
 CHECK (hold_kind IN ('loss','damage','declined_return','material_change'));

CREATE TABLE l24_service_work_hold_resolutions (
    operation_id uuid PRIMARY KEY,
    hold_operation_id uuid NOT NULL UNIQUE REFERENCES l24_service_work_holds(operation_id),
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    request_digest text NOT NULL,
    receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt)='object'),
    delivered boolean NOT NULL DEFAULT false,
    next_try_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION l24_service_work_resolution_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION 'Service work resolution history cannot be deleted';
    END IF;
    IF (NEW.operation_id,NEW.hold_operation_id,NEW.order_id,NEW.request_digest,NEW.receipt)
       IS DISTINCT FROM (OLD.operation_id,OLD.hold_operation_id,OLD.order_id,OLD.request_digest,OLD.receipt)
       OR (OLD.delivered AND NOT NEW.delivered) THEN
        RAISE EXCEPTION 'Service work resolution binding is immutable';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_service_work_resolution_immutable BEFORE UPDATE OR DELETE ON l24_service_work_hold_resolutions
 FOR EACH ROW EXECUTE FUNCTION l24_service_work_resolution_guard();
CREATE INDEX l24_service_work_resolution_due ON l24_service_work_hold_resolutions(next_try_at,operation_id)
 WHERE NOT delivered;
