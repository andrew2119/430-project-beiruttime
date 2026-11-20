CREATE TABLE l22_price_observations (
    watch text PRIMARY KEY,
    revision bigint NOT NULL CHECK (revision > 0),
    snapshot text NOT NULL
);
