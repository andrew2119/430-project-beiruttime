CREATE TABLE l24_consent_withdrawals (
    consent_id uuid PRIMARY KEY,
    request_id uuid NOT NULL,
    request_revision integer NOT NULL CHECK (request_revision >= 1),
    buyer_id uuid NOT NULL,
    brand_id uuid NOT NULL,
    consent_revision integer NOT NULL CHECK (consent_revision >= 2)
);
CREATE INDEX l24_consent_withdrawals_scope
    ON l24_consent_withdrawals(request_id, request_revision, buyer_id, brand_id);

CREATE TABLE l24_consent_watch_holds (
    watch_id uuid NOT NULL,
    binding_hash text NOT NULL,
    request_id uuid NOT NULL,
    request_revision integer NOT NULL,
    buyer_id uuid NOT NULL,
    brand_id uuid NOT NULL,
    PRIMARY KEY (watch_id, binding_hash),
    FOREIGN KEY (watch_id, binding_hash) REFERENCES l24_eligibility_watch_fences(watch_id, binding_hash) ON DELETE CASCADE
);
CREATE INDEX l24_consent_watch_scope ON l24_consent_watch_holds(request_id, request_revision, buyer_id, brand_id);
