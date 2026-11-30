-- Every new offer counts the seller's recent declines of this watch, so declines are found by offer.
CREATE INDEX IF NOT EXISTS l14_pricing_operation_declined ON l14_pricing_operations ((result->'offer'->>'id'))
 WHERE result->'offer'->>'state'='rejected';
