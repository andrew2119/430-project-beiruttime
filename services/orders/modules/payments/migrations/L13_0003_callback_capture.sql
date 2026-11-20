CREATE TABLE l13_simulator_callback_captures (
 event_id uuid PRIMARY KEY REFERENCES l13_payment_callbacks(event_id),
 attempt_id uuid NOT NULL REFERENCES l13_payment_attempts(id),
 payload bytea NOT NULL CHECK(octet_length(payload)<=16384),
 signature text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX l13_simulator_capture_attempt ON l13_simulator_callback_captures(attempt_id,created_at DESC);
CREATE TRIGGER l13_simulator_capture_immutable BEFORE UPDATE OR DELETE ON l13_simulator_callback_captures
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
