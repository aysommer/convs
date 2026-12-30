CREATE TABLE convs.idempotency_records (
    account_id uuid NOT NULL CHECK (account_id <> '00000000-0000-0000-0000-000000000000'),
    operation text NOT NULL CHECK (operation = 'resource.change.v1'),
    request_key uuid NOT NULL CHECK (request_key <> '00000000-0000-0000-0000-000000000000'),
    fingerprint bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
    resource_id uuid,
    revision bigint CHECK (revision > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (account_id, operation, request_key),
    CHECK ((resource_id IS NULL) = (revision IS NULL))
);
