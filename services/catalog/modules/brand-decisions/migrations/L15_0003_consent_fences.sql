-- A buyer's withdrawal of consent fences production for the request built from that draft.
-- One row per consent revision; the fence holds while the request is at or below the revision it had
-- when the fence was set, and a correction (a new request revision, with fresh consent) lifts it.
CREATE TABLE catalog_consent_fences (
 consent_id uuid NOT NULL, revision integer NOT NULL CHECK(revision >= 1),
 draft_id uuid NOT NULL, buyer_id uuid NOT NULL, brand_id uuid NOT NULL,
 fenced_request_revision integer NOT NULL DEFAULT 0 CHECK(fenced_request_revision >= 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(consent_id, revision)
);
CREATE INDEX catalog_consent_fences_draft ON catalog_consent_fences(draft_id);
