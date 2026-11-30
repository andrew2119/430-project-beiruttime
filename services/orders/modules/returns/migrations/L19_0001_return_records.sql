CREATE TABLE IF NOT EXISTS l19_returns (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    buyer_id uuid NOT NULL,
    organization_id uuid NOT NULL,
    state text NOT NULL CHECK(state IN ('requested','permitted','declined','unresolved','received')),
    reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 1000),
    decided_by uuid,
    decision_reason text CHECK(length(decision_reason) BETWEEN 1 AND 1000),
    decided_at timestamptz,
    revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
    requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK((state='requested')=(decided_by IS NULL)),
    CHECK((decided_by IS NULL)=(decision_reason IS NULL) AND (decided_by IS NULL)=(decided_at IS NULL)),
    CHECK(decided_by IS NULL OR decided_by<>buyer_id)
);
CREATE TABLE IF NOT EXISTS l19_return_receipts (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l19_returns(order_id),
    received_by uuid NOT NULL,
    problem text CHECK(problem IN ('wrong_watch','missing_accessories','condition')),
    actual_watch text NOT NULL CHECK(length(actual_watch) BETWEEN 1 AND 300),
    accessories jsonb NOT NULL,
    condition text NOT NULL CHECK(length(condition) BETWEEN 1 AND 2000),
    location text NOT NULL CHECK(length(location) BETWEEN 1 AND 200),
    occurred_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    revision bigint NOT NULL CHECK(revision>0),
    UNIQUE(order_id,revision)
);
-- A receipt without a problem completes the return, and there is only one.
CREATE UNIQUE INDEX IF NOT EXISTS l19_one_complete_return ON l19_return_receipts(order_id) WHERE problem IS NULL;
