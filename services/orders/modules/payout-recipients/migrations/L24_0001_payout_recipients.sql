CREATE TABLE l24_payout_recipient_versions (
    recipient_id uuid NOT NULL,
    owner_id uuid NOT NULL,
    organization_id uuid,
    revision bigint NOT NULL CHECK (revision > 0),
    route text NOT NULL CHECK (route IN ('whish','omt')),
    reference text NOT NULL CHECK (reference ~ '^synthetic_[a-zA-Z0-9_-]{1,64}$'),
    proof_id uuid NOT NULL UNIQUE,
    CHECK (organization_id IS NULL OR organization_id=owner_id),
    PRIMARY KEY (recipient_id, revision)
);
CREATE TABLE l24_payout_recipient_operations (
    operation_id uuid PRIMARY KEY,
    recipient_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    request_digest text NOT NULL,
    outcome jsonb NOT NULL
);
CREATE TABLE l24_payout_recipient_transfers (
    transfer_id uuid PRIMARY KEY REFERENCES l13_money_operations(id),
    recipient_id uuid NOT NULL,
    recipient_revision bigint NOT NULL,
    FOREIGN KEY (recipient_id, recipient_revision) REFERENCES l24_payout_recipient_versions(recipient_id, revision)
);
CREATE TABLE l24_payout_recipient_outbox (
    operation_id uuid PRIMARY KEY REFERENCES l24_payout_recipient_operations(operation_id),
    recipient_revision bigint NOT NULL CHECK (recipient_revision > 0),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER l24_payout_versions_immutable BEFORE UPDATE OR DELETE ON l24_payout_recipient_versions
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l24_payout_operations_immutable BEFORE UPDATE OR DELETE ON l24_payout_recipient_operations
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l24_payout_transfers_immutable BEFORE UPDATE OR DELETE ON l24_payout_recipient_transfers
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
