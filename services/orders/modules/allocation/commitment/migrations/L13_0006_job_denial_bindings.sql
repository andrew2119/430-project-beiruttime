CREATE TABLE l13_job_denial_bindings (
 operation_id uuid PRIMARY KEY REFERENCES l08_operations(id),
 binding jsonb NOT NULL
);
CREATE TRIGGER l13_job_denial_binding_immutable BEFORE UPDATE OR DELETE ON l13_job_denial_bindings
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
