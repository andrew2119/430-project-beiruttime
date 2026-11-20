CREATE TABLE l24_custody_origins (
    operation_id text PRIMARY KEY REFERENCES l24_custody_operations(operation_id)
);
CREATE TRIGGER l24_custody_origin_immutable BEFORE UPDATE OR DELETE ON l24_custody_origins
 FOR EACH ROW EXECUTE FUNCTION l13_journal_immutable();
