CREATE TABLE l13_job_grant_redemptions (
    grant_id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id) DEFERRABLE INITIALLY DEFERRED,
    purpose text NOT NULL CHECK (purpose IN ('allocation', 'execution')),
    operation_key text NOT NULL
);

INSERT INTO l13_job_grant_redemptions(grant_id, order_id, purpose, operation_key)
SELECT DISTINCT ON (binding->>'grant_id')
    (binding->>'grant_id')::uuid, order_id, 'allocation', binding->>'operation_key'
FROM l13_job_bindings
ORDER BY binding->>'grant_id', order_id
ON CONFLICT DO NOTHING;

CREATE TRIGGER l13_job_grant_redemption_immutable
BEFORE UPDATE OR DELETE ON l13_job_grant_redemptions
FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
