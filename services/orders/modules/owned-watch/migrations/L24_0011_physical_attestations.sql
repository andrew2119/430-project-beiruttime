CREATE TABLE l24_service_handoff_attestations (
    operation_id text PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    attestation jsonb NOT NULL CHECK (jsonb_typeof(attestation)='object')
);
CREATE TABLE l24_service_watch_evidence (
    evidence_id uuid PRIMARY KEY,
    operation_id uuid NOT NULL UNIQUE,
    evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='object'),
    signer_id uuid NOT NULL
);
CREATE TRIGGER l24_service_handoff_attestation_immutable BEFORE UPDATE OR DELETE ON l24_service_handoff_attestations
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l24_service_watch_evidence_immutable BEFORE UPDATE OR DELETE ON l24_service_watch_evidence
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
