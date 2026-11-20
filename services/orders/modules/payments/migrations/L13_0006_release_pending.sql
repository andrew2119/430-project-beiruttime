CREATE TABLE l13_release_recovery_pending (
 event_id uuid PRIMARY KEY REFERENCES l13_money_callbacks(event_id),
 operation_id uuid NOT NULL REFERENCES l13_money_operations(id),
 sequence bigint NOT NULL
);
CREATE INDEX l13_release_pending_operation ON l13_release_recovery_pending(operation_id,sequence);
CREATE TRIGGER l13_release_pending_immutable BEFORE UPDATE OR DELETE ON l13_release_recovery_pending
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
