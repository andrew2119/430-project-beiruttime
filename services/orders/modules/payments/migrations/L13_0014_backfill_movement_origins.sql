-- A release recovery resolution identifies the signed callback applied by recovery.
-- A confirmed callback result alone can echo a posting and cannot prove origin.
WITH movements AS (
    SELECT m.*, p.posted_at, m.request->'release_amounts' AS release
    FROM l13_money_operations m
    JOIN l13_journal_postings p ON p.movement_id=m.id AND p.id=m.id
        AND p.order_id=m.order_id AND p.total_minor=m.amount_minor AND p.currency='USD' AND p.simulated
    WHERE m.kind='release' AND m.state='confirmed'
      AND m.sequence>0 AND m.revision>1
      AND NOT EXISTS (SELECT 1 FROM l13_movement_origins o WHERE o.operation_id=m.id)
), exact_postings AS (
    SELECT m.*
    FROM movements m
    WHERE (SELECT jsonb_object_agg(e.account,e.amount_minor) FROM l13_journal_entries e WHERE e.group_id=m.id)
        = (SELECT jsonb_object_agg(expected.account,expected.amount)
           FROM (VALUES
               ('buyer_held', m.amount_minor),
               ('simulated_clearing', -(m.release->>'transfer_minor')::bigint),
               ('fee_income', -(m.release->>'business_fee_minor')::bigint-(m.release->>'buyer_fee_minor')::bigint),
               ('transport_payable', -(m.release->>'shipping_minor')::bigint),
               ('tax_payable', -(m.release->>'tax_minor')::bigint)
           ) expected(account,amount)
           WHERE expected.amount<>0)
      AND (SELECT sum(e.amount_minor) FROM l13_journal_entries e WHERE e.group_id=m.id)=0
      AND m.release @> jsonb_build_object('gross_minor',m.amount_minor)
), candidates AS (
    SELECT m.id AS operation_id, m.revision AS operation_revision, c.event_id,
           count(*) OVER (PARTITION BY m.id) AS matches
    FROM exact_postings m
    JOIN l13_release_recovery_confirmations proof ON proof.operation_id=m.id AND proof.sequence=m.sequence
    JOIN l13_money_callbacks c ON c.event_id=proof.event_id AND c.operation_id=m.id
    WHERE EXISTS (
        SELECT 1 FROM l13_release_recovery_resolutions x
        JOIN l13_money_reconciliations r ON r.event_id=x.review_event_id AND r.operation_id=m.id
        WHERE x.outcome_event_id=proof.event_id
    )
      AND c.digest ~ '^[0-9a-f]{64}$'
      AND c.received_at<=m.posted_at
      AND c.result @> jsonb_build_object(
          'schema_version',3,'operation_id',m.id,'order_id',m.order_id,
          'amount_minor',m.amount_minor,'currency','USD','simulated',true,
          'state','pending','revision',m.revision-1,'journal_group_id',NULL
      )
)
INSERT INTO l13_movement_origins(operation_id,operation_revision,confirmation_event_id)
SELECT operation_id,operation_revision,event_id
FROM candidates WHERE matches=1
ON CONFLICT (operation_id) DO NOTHING;
