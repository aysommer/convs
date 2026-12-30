-- Additive schema; the existing foundation compatibility epoch remains unchanged.
CREATE TABLE convs.data_foundation (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version integer NOT NULL CHECK (version = 2)
);
INSERT INTO convs.data_foundation (version) VALUES (2);

CREATE TABLE convs.outbox (
    id uuid PRIMARY KEY CHECK (id <> '00000000-0000-0000-0000-000000000000'),
    recipient_id uuid NOT NULL CHECK (recipient_id <> '00000000-0000-0000-0000-000000000000'),
    resource_id uuid NOT NULL CHECK (resource_id <> '00000000-0000-0000-0000-000000000000'),
    revision bigint NOT NULL CHECK (revision > 0),
    kind text NOT NULL CHECK (kind = 'resource.changed.v1'),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'delivered', 'dead')),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    lease_token uuid,
    leased_until timestamptz,
    finished_at timestamptz,
    last_failure text CHECK (last_failure IN ('transient', 'lease_expired')),
    UNIQUE (recipient_id, resource_id, revision, kind),
    CHECK ((state = 'leased') = (lease_token IS NOT NULL AND leased_until IS NOT NULL)),
    CHECK ((lease_token IS NULL) = (leased_until IS NULL)),
    CHECK ((state IN ('delivered', 'dead')) = (finished_at IS NOT NULL))
);
CREATE INDEX outbox_pending ON convs.outbox (available_at, id) WHERE state = 'pending';
CREATE INDEX outbox_leased ON convs.outbox (leased_until, id) WHERE state = 'leased';
CREATE INDEX outbox_oldest ON convs.outbox (created_at) WHERE state IN ('pending', 'leased');

-- A receipt is a durable, content-free invalidation; it grants no read access.
CREATE TABLE convs.delivery_receipts (
    job_id uuid PRIMARY KEY REFERENCES convs.outbox(id) ON DELETE RESTRICT,
    delivered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Recipient and resource identity are derived through the referenced outbox row.
-- Keeping a single source prevents a receipt from naming a different recipient.
