CREATE TABLE l13_release_recovery_declines (
 event_id uuid PRIMARY KEY REFERENCES l13_money_callbacks(event_id),
 operation_id uuid NOT NULL REFERENCES l13_money_operations(id),
 sequence bigint NOT NULL,
 payload bytea NOT NULL CHECK(octet_length(payload)<=8192),
 signature text NOT NULL
);
CREATE INDEX l13_release_decline_operation ON l13_release_recovery_declines(operation_id,sequence);
CREATE TRIGGER l13_release_decline_immutable BEFORE UPDATE OR DELETE ON l13_release_recovery_declines
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
