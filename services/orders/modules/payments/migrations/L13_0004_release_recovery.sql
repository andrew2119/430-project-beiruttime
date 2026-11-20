CREATE TABLE l13_release_recovery_checks (
 event_id uuid PRIMARY KEY REFERENCES l13_money_reconciliations(event_id)
);
CREATE TABLE l13_release_recovery_confirmations (
 event_id uuid PRIMARY KEY REFERENCES l13_money_callbacks(event_id),
 operation_id uuid NOT NULL REFERENCES l13_money_operations(id),
 sequence bigint NOT NULL,
 payload bytea NOT NULL CHECK(octet_length(payload)<=8192),
 signature text NOT NULL
);
CREATE TABLE l13_release_recovery_resolutions (
 review_event_id uuid PRIMARY KEY REFERENCES l13_release_recovery_checks(event_id),
 confirmation_event_id uuid NOT NULL REFERENCES l13_release_recovery_confirmations(event_id),
 actor_id uuid NOT NULL,
 resolved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER l13_release_check_immutable BEFORE UPDATE OR DELETE ON l13_release_recovery_checks
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l13_release_confirmation_immutable BEFORE UPDATE OR DELETE ON l13_release_recovery_confirmations
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE TRIGGER l13_release_resolution_immutable BEFORE UPDATE OR DELETE ON l13_release_recovery_resolutions
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
CREATE VIEW l13_money_reconciliations_active AS
 SELECT r.* FROM l13_money_reconciliations r
 WHERE NOT EXISTS (SELECT 1 FROM l13_release_recovery_resolutions x WHERE x.review_event_id=r.event_id);
