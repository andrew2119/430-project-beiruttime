-- Earlier terminal receipts removed their command bindings. Recover the exact
-- immutable revision from the accepted receipt, without requeuing delivery.
INSERT INTO identity_data_outbox(id,operation,domain,command_revision)
SELECT r.id || ':' || d.domain,r.id,d.domain,(d.receipt->>'expected_revision')::integer
FROM identity_data_requests r
CROSS JOIN LATERAL jsonb_each(r.body::jsonb->'domains') AS d(domain,receipt)
WHERE d.receipt->>'state' IN ('deleted','redacted','exported')
ON CONFLICT(id) DO NOTHING;
