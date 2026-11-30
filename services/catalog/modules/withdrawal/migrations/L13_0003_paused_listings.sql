-- Widens the listing status check so a seller can pause a listing. No row changes; safe to run again.
ALTER TABLE catalog_listings DROP CONSTRAINT IF EXISTS catalog_listings_status_check;
ALTER TABLE catalog_listings ADD CONSTRAINT catalog_listings_status_check
 CHECK(status IN ('draft','publication_pending','published','paused','withdrawal_pending','withdrawn'));
