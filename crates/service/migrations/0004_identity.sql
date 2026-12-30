CREATE TABLE convs.accounts (
    id uuid PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (octet_length(email) BETWEEN 3 AND 254 AND email = lower(email)),
    handle text NOT NULL UNIQUE CHECK (handle ~ '^[a-z0-9_]{3,32}$'),
    display_name text NOT NULL CHECK (octet_length(display_name) BETWEEN 1 AND 160),
    password_hash text NOT NULL,
    verified_at timestamptz,
    privileged boolean NOT NULL DEFAULT false,
    credential_revision bigint NOT NULL DEFAULT 1 CHECK (credential_revision > 0),
    policy_revision bigint NOT NULL DEFAULT 1 CHECK (policy_revision > 0),
    factor_secret bytea,
    factor_step bigint NOT NULL DEFAULT -1,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE convs.sessions (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    digest bytea NOT NULL UNIQUE CHECK (octet_length(digest) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    authenticated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
    revoked_at timestamptz,
    CHECK (expires_at > created_at)
);
CREATE INDEX sessions_account_idx ON convs.sessions(account_id, created_at DESC) WHERE revoked_at IS NULL;

CREATE TABLE convs.invitations (
    id uuid PRIMARY KEY,
    inviter_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    digest bytea NOT NULL UNIQUE CHECK (octet_length(digest) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
    revoked_at timestamptz,
    consumed_at timestamptz,
    CHECK (revoked_at IS NULL OR consumed_at IS NULL)
);
CREATE INDEX invitations_owner_idx ON convs.invitations(inviter_id, created_at DESC);

CREATE TABLE convs.auth_proofs (
    digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
    account_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    purpose text NOT NULL CHECK (purpose IN ('verify', 'reset', 'email', 'factor')),
    revision bigint NOT NULL CHECK (revision > 0),
    new_email text,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    CHECK ((purpose = 'email') = (new_email IS NOT NULL))
);
CREATE INDEX auth_proofs_account_idx ON convs.auth_proofs(account_id, purpose) WHERE consumed_at IS NULL;

CREATE TABLE convs.factor_enrollments (
    account_id uuid PRIMARY KEY REFERENCES convs.accounts(id) ON DELETE CASCADE,
    secret bytea NOT NULL,
    revision bigint NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE TABLE convs.recovery_codes (
    account_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    digest bytea NOT NULL CHECK (octet_length(digest) = 32),
    used_at timestamptz,
    PRIMARY KEY (account_id,digest)
);

CREATE TABLE convs.auth_mail (
    id uuid PRIMARY KEY,
    payload bytea,
    created_at timestamptz NOT NULL DEFAULT now(),
    available_at timestamptz NOT NULL DEFAULT now(),
    lease_id uuid,
    leased_until timestamptz,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    delivered_at timestamptz,
    CHECK ((lease_id IS NULL) = (leased_until IS NULL)),
    CHECK ((payload IS NULL) = (delivered_at IS NOT NULL OR attempts = 5 AND lease_id IS NULL))
);
CREATE INDEX auth_mail_pending_idx ON convs.auth_mail(available_at) WHERE payload IS NOT NULL;
