-- Add-only: the allowed notice kinds are the list from L07_0003 exactly, plus the four offer kinds.
-- No row is written or changed. Rerunning it leaves the same check in place.
-- Way back: revert the code and leave this wider list in place; never narrow it while offer notices exist.
ALTER TABLE l07_notices DROP CONSTRAINT IF EXISTS l07_notices_kind_check;
ALTER TABLE l07_notices ADD CONSTRAINT l07_notices_kind_check CHECK(kind IN ('quote_ready','bid_accepted','outbid','reservation_ready','payment_required','case_update','offer_received','offer_accepted','offer_declined','offer_countered'));
