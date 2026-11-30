CREATE TABLE l24_customization_seller_bases (
    operation_id uuid PRIMARY KEY,
    request_id uuid NOT NULL,
    request_revision integer NOT NULL CHECK (request_revision >= 1),
    buyer_id uuid NOT NULL,
    brand_id uuid NOT NULL,
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    watch_revision bigint NOT NULL CHECK (watch_revision >= 1),
    source_revision integer NOT NULL CHECK (source_revision >= 1),
    seller_actor_id uuid NOT NULL,
    request jsonb NOT NULL,
    command jsonb NOT NULL,
    catalog_ack jsonb,
    rejected boolean NOT NULL DEFAULT false,
    retry_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (request_id, request_revision)
);
CREATE INDEX l24_customization_seller_base_delivery ON l24_customization_seller_bases(retry_at, operation_id)
    WHERE catalog_ack IS NULL AND NOT rejected;
