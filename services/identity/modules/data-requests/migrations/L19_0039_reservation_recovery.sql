CREATE TABLE identity_possession_reservation_releases (
    id uuid PRIMARY KEY,
    request_id text NOT NULL,
    orders_released boolean NOT NULL DEFAULT false,
    retry_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX identity_possession_reservation_release_due
ON identity_possession_reservation_releases(retry_at,id);
