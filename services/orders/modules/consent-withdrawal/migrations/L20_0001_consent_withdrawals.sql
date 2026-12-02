-- One durable record per consent withdrawal Eligibility asked Orders to fence, keyed by consent and its revision.
-- It is also the permanent fence for that buyer, brand, request and request revision: a row is never removed.
-- New table only; safe to run twice.
CREATE TABLE IF NOT EXISTS l20_consent_withdrawals (
 consent_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision >= 1),
 buyer_id uuid NOT NULL,
 brand_id uuid NOT NULL,
 request_id uuid NOT NULL,
 request_revision integer NOT NULL CHECK(request_revision >= 1),
 status text NOT NULL CHECK(status IN ('fenced')),
 held_jobs integer NOT NULL CHECK(held_jobs >= 0),
 event_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(consent_id, revision)
);
CREATE INDEX IF NOT EXISTS l20_consent_withdrawals_request
 ON l20_consent_withdrawals(buyer_id, request_id, request_revision);
CREATE OR REPLACE FUNCTION l20_consent_withdrawals_permanent() RETURNS trigger AS $$
BEGIN
 IF TG_OP = 'DELETE' OR (NEW.consent_id, NEW.revision, NEW.buyer_id, NEW.brand_id, NEW.request_id, NEW.request_revision)
    IS DISTINCT FROM (OLD.consent_id, OLD.revision, OLD.buyer_id, OLD.brand_id, OLD.request_id, OLD.request_revision) THEN
  RAISE EXCEPTION 'A consent fence is permanent' USING ERRCODE = '23000';
 END IF;
 RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS l20_consent_withdrawals_permanent ON l20_consent_withdrawals;
CREATE TRIGGER l20_consent_withdrawals_permanent BEFORE UPDATE OR DELETE ON l20_consent_withdrawals
 FOR EACH ROW EXECUTE FUNCTION l20_consent_withdrawals_permanent();
