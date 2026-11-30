-- Checkout records the posting and its verified callback in the same transaction.
-- Subsequent callbacks for the attempt return a different outcome code.
WITH confirmations AS (
    SELECT g.id AS posting_id, c.event_id,
           count(*) OVER (PARTITION BY g.id) AS matches
    FROM l13_journal_groups g
    JOIN l13_payment_attempts a ON a.id = g.attempt_id
        AND a.order_id = g.order_id AND a.currency = g.currency AND a.total_minor = g.total_minor
    JOIN l13_payment_callbacks c ON c.attempt_id = a.id
    WHERE g.currency = 'USD'
      AND c.outcome @> jsonb_build_object(
          'status', 'succeeded', 'code', 'confirmed', 'paid', true,
          'attempt', jsonb_build_object(
              'id', a.id, 'order_id', a.order_id, 'buyer_id', a.buyer_id,
              'quote_id', a.quote_id, 'quote_revision', a.quote_revision,
              'route', a.route, 'reference', a.reference, 'currency', a.currency,
              'total_minor', a.total_minor, 'state', 'confirmed', 'simulated', true
          )
      )
      AND NOT EXISTS (SELECT 1 FROM l13_payment_origins p WHERE p.posting_id = g.id)
)
INSERT INTO l13_payment_origins(posting_id, confirmation_event_id)
SELECT posting_id, event_id
FROM confirmations
WHERE matches = 1;
