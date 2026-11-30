CREATE TABLE l24_d24_work_freeze_outbox (
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    operation_id uuid NOT NULL,
    attempt_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    organization_id uuid NOT NULL,
    job_id uuid NOT NULL REFERENCES l21_brand_jobs(id),
    command jsonb NOT NULL CHECK(jsonb_typeof(command)='object'),
    binding jsonb NOT NULL CHECK(jsonb_typeof(binding)='object'),
    raw bytea NOT NULL CHECK(octet_length(raw) BETWEEN 1 AND 32768),
    binding_hash text PRIMARY KEY CHECK(binding_hash~'^[a-f0-9]{64}$'),
    held_until timestamptz NOT NULL,
    state text NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared','recorded','aborted')),
    work_revision bigint CHECK(work_revision>=0),
    acknowledged boolean NOT NULL DEFAULT false,
    outcome_work_revision bigint CHECK(outcome_work_revision>=0),
    peer_superseded boolean NOT NULL DEFAULT false,
    next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK((work_revision IS NOT NULL)=(state='recorded')),
    CHECK(NOT acknowledged OR state<>'prepared'),
    CHECK(acknowledged OR outcome_work_revision IS NULL),
    CHECK(NOT peer_superseded OR state<>'recorded')
);
CREATE UNIQUE INDEX l24_d24_one_active_freeze ON l24_d24_work_freeze_outbox(order_id)
 WHERE state<>'aborted' OR NOT acknowledged;
CREATE INDEX l24_d24_freeze_operation_history ON l24_d24_work_freeze_outbox(operation_id,attempt_no DESC);
CREATE INDEX l24_d24_freeze_order_history ON l24_d24_work_freeze_outbox(order_id,attempt_no DESC);
CREATE INDEX l24_d24_freeze_outcome_retry ON l24_d24_work_freeze_outbox(next_attempt_at,order_id) WHERE NOT acknowledged;
CREATE TRIGGER l24_d24_freeze_intent_immutable BEFORE UPDATE OF order_id,operation_id,attempt_no,organization_id,job_id,command,
 binding,raw,binding_hash,held_until OR DELETE ON l24_d24_work_freeze_outbox
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

CREATE FUNCTION l24_guard_d24_freeze_commit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.state<>'recorded' AND NEW.state='recorded' AND (clock_timestamp()>=NEW.held_until
        OR NOT EXISTS(SELECT 1 FROM l24_d24_requests r WHERE r.order_id=NEW.order_id
            AND r.operation_id=NEW.operation_id AND r.command=NEW.command)) THEN
        RAISE EXCEPTION 'Current D24 freeze required at cancellation commit' USING ERRCODE='55P03';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER l24_d24_freeze_commit AFTER UPDATE ON l24_d24_work_freeze_outbox
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION l24_guard_d24_freeze_commit();
