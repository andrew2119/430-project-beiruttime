CREATE TABLE IF NOT EXISTS l24_custody (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    watch_id uuid NOT NULL REFERENCES l08_watches(id),
    route text NOT NULL CHECK(route IN ('private','dealer','brand','job')),
    state text NOT NULL CHECK(state IN ('awaiting_handover','handed_to_expert','with_expert','handed_to_buyer','received','held','returned')),
    holder_id uuid NOT NULL,
    operator_id uuid NOT NULL,
    problem text CHECK(problem IN ('wrong_watch','missing_accessories','condition')),
    revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
    buyer_receipt_id uuid,
    buyer_received_at timestamptz,
    window_hours integer CHECK(window_hours>=72),
    closes_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK((state='held')=(problem IS NOT NULL)),
    CHECK(state<>'received' OR buyer_receipt_id IS NOT NULL),
    CHECK((buyer_receipt_id IS NULL)=(buyer_received_at IS NULL)
      AND (buyer_receipt_id IS NULL)=(window_hours IS NULL)
      AND (buyer_receipt_id IS NULL)=(closes_at IS NULL)),
    CHECK(route='private' OR window_hours IS NULL OR window_hours>=168)
);
CREATE TABLE IF NOT EXISTS l24_expert_assignments (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    expert_id uuid NOT NULL,
    assigned_by uuid NOT NULL,
    revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
    assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ended_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS l24_one_open_expert ON l24_expert_assignments(order_id) WHERE ended_at IS NULL;
CREATE TABLE IF NOT EXISTS l24_handovers (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    kind text NOT NULL CHECK(kind IN ('to_expert','expert_receipt','to_buyer','buyer_receipt','problem')),
    assignment_id uuid REFERENCES l24_expert_assignments(id),
    watch_revision bigint NOT NULL CHECK(watch_revision>0),
    actor_id uuid NOT NULL,
    from_id uuid NOT NULL,
    to_id uuid NOT NULL,
    actual_watch text NOT NULL CHECK(length(actual_watch) BETWEEN 1 AND 300),
    accessories jsonb NOT NULL,
    condition text NOT NULL CHECK(length(condition) BETWEEN 1 AND 2000),
    location text NOT NULL CHECK(length(location) BETWEEN 1 AND 200),
    occurred_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    revision bigint NOT NULL CHECK(revision>0),
    UNIQUE(order_id,revision),
    CHECK((kind IN ('to_expert','expert_receipt'))=(assignment_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS l24_one_expert_receipt ON l24_handovers(assignment_id) WHERE kind='expert_receipt';
CREATE TABLE IF NOT EXISTS l24_business_assurance (
    id uuid PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES l08_orders(id),
    organization_id uuid NOT NULL,
    business_kind text NOT NULL CHECK(business_kind IN ('dealer','brand')),
    source_revision bigint NOT NULL CHECK(source_revision>0),
    checked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS l24_assurance_order ON l24_business_assurance(order_id,checked_at DESC);
