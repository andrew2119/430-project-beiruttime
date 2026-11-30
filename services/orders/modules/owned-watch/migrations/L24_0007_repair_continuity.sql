ALTER TABLE l08_orders DROP CONSTRAINT l13_commitment_successor_not_self;
ALTER TABLE l08_orders ADD CONSTRAINT l13_commitment_successor_not_self
 CHECK (commitment_successor_id IS NULL OR (commitment_successor_id<>id AND order_kind IN ('sale','service_job')));

CREATE TABLE l24_assessment_repair_transitions (
    assessment_order_id uuid PRIMARY KEY REFERENCES l24_maintenance_assessments(order_id),
    repair_order_id uuid NOT NULL UNIQUE REFERENCES l08_orders(id),
    assessment_receipt_id uuid NOT NULL UNIQUE REFERENCES l24_maintenance_assessment_receipts(receipt_id),
    assessment_posting_id uuid NOT NULL UNIQUE REFERENCES l13_journal_postings(id),
    assessment_watch_revision bigint NOT NULL CHECK (assessment_watch_revision >= 1),
    assessment_incident_revision bigint NOT NULL CHECK (assessment_incident_revision >= 0),
    repair_watch_revision bigint NOT NULL CHECK (repair_watch_revision > assessment_watch_revision),
    custodian_id uuid NOT NULL,
    assessment_fee_minor bigint NOT NULL CHECK (assessment_fee_minor > 0),
    assessment_offer_id uuid NOT NULL,
    assessment_offer_revision bigint NOT NULL CHECK (assessment_offer_revision >= 1),
    assessment_policy_revision bigint NOT NULL CHECK (assessment_policy_revision >= 1)
);
CREATE TRIGGER l24_assessment_repair_transition_immutable BEFORE UPDATE OR DELETE ON l24_assessment_repair_transitions
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();

CREATE FUNCTION l24_guard_assessment_successor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.order_kind='service_job' AND NEW.commitment_successor_id IS DISTINCT FROM OLD.commitment_successor_id
       AND (OLD.commitment_successor_id IS NOT NULL OR NOT EXISTS (
           SELECT 1 FROM l24_maintenance_assessments a WHERE a.order_id=NEW.id
       )) THEN
        RAISE EXCEPTION 'Only an exact assessment may link one repair successor';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_guard_assessment_successor BEFORE UPDATE OF commitment_successor_id ON l08_orders
 FOR EACH ROW EXECUTE FUNCTION l24_guard_assessment_successor();

CREATE FUNCTION l24_require_assessment_repair_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.order_kind='service_job' AND NEW.commitment_successor_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM l24_assessment_repair_transitions t JOIN l08_orders successor ON successor.id=t.repair_order_id
         WHERE t.assessment_order_id=NEW.id AND t.repair_order_id=NEW.commitment_successor_id
           AND successor.order_kind='service_job' AND successor.watch_id=NEW.watch_id
           AND successor.buyer_id=NEW.buyer_id AND successor.organization_id=NEW.organization_id
    ) THEN
        RAISE EXCEPTION 'Assessment successor requires matching custody and fee continuity';
    END IF;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER l24_require_assessment_repair_transition AFTER UPDATE ON l08_orders
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.commitment_successor_id IS NOT NULL AND NEW.order_kind='service_job')
 EXECUTE FUNCTION l24_require_assessment_repair_transition();

CREATE FUNCTION l24_guard_repair_unpaid_release() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state='expired_released'
       AND EXISTS(SELECT 1 FROM l24_assessment_repair_transitions WHERE repair_order_id=NEW.id)
       AND NOT EXISTS (SELECT 1 FROM l24_custody_records c
           JOIN l24_custody_operations r ON r.order_id=c.order_id AND r.operation_id=c.body::jsonb->>'receipt_id'
           JOIN l24_custody_origins origin ON origin.operation_id=r.operation_id
           WHERE c.order_id=NEW.id::text AND c.body::jsonb->>'state'='returned'
             AND c.body::jsonb->'held'='false'::jsonb AND r.result::jsonb->>'state'='returned'
             AND r.result::jsonb->>'to_actor'=NEW.buyer_id::text) THEN
       RAISE EXCEPTION 'Carried repair custody has no controlled handback';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER l24_guard_repair_unpaid_release BEFORE UPDATE ON l08_orders
 FOR EACH ROW EXECUTE FUNCTION l24_guard_repair_unpaid_release();
