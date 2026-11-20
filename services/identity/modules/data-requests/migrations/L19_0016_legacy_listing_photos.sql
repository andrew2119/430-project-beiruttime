-- The existing trigger detaches the bytes under their assigned generation ID.
-- The issued challenge and its revision stay intact.
UPDATE l02_listing_reviews
SET photo=NULL
WHERE photo IS NOT NULL AND photo_id IS NOT NULL
  AND proof->>'state'='issued' AND proof->>'evidence_ref' IS NULL;
