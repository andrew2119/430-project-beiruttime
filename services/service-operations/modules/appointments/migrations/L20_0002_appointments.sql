-- Private visit requests. Additive and safe to run again; a visit conveys no custody or work permission.
CREATE TABLE IF NOT EXISTS appointment_visits (
 id uuid PRIMARY KEY,
 case_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 business_name text NOT NULL CHECK (length(business_name) BETWEEN 1 AND 120),
 state text NOT NULL CHECK (state IN ('requested','confirmed','cancelled')),
 revision integer NOT NULL CHECK (revision > 0),
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
 body jsonb NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS appointment_visits_business ON appointment_visits (organization_id, starts_at, id);
CREATE INDEX IF NOT EXISTS appointment_visits_customer ON appointment_visits (customer_id, starts_at, id);
CREATE TABLE IF NOT EXISTS appointment_receipts (
 operation_id uuid PRIMARY KEY,
 appointment_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 command text NOT NULL,
 result jsonb NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
