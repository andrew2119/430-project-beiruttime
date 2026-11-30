-- Reopen legacy HTTP acknowledgements that have no recorded domain receipt.
UPDATE outbox o SET
    delivered_at=CASE WHEN jsonb_exists(r.body::jsonb->'domains', o.envelope->'data'->>'domain')
                      THEN coalesce(o.delivered_at,now()) END,
    lease_token=NULL,
    leased_until=NULL
FROM identity_data_requests r
WHERE o.envelope->>'type'='data-requests.command.v1'
  AND o.destination='data-request:' || (o.envelope->'data'->>'domain')
  AND r.id=o.envelope->'data'->>'operation_id';

UPDATE identity_data_outbox c SET attempts=0
FROM identity_data_requests r
WHERE r.id=c.operation AND jsonb_exists(r.body::jsonb->'domains', c.domain);
