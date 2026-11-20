CREATE TABLE l13_legacy_release_reservations (
    operation_id uuid PRIMARY KEY REFERENCES l13_money_operations(id)
);
CREATE TRIGGER l13_legacy_release_reservation_immutable BEFORE UPDATE OR DELETE ON l13_legacy_release_reservations
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();

ALTER TABLE l13_release_recovery_resolutions
 DROP CONSTRAINT l13_release_recovery_resolutions_confirmation_event_id_fkey;
ALTER TABLE l13_release_recovery_resolutions RENAME COLUMN confirmation_event_id TO outcome_event_id;
ALTER TABLE l13_release_recovery_resolutions ADD FOREIGN KEY (outcome_event_id)
 REFERENCES l13_money_callbacks(event_id);

-- Prior versions opened a review on receipt of a signed decline.
INSERT INTO l13_release_recovery_checks(event_id)
 SELECT r.event_id FROM l13_money_reconciliations r
 JOIN l13_release_recovery_declines d ON d.event_id=r.event_id AND d.operation_id=r.operation_id
 ON CONFLICT DO NOTHING;
