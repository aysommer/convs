CREATE TABLE convs.host_controls (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
    registration_paused boolean NOT NULL DEFAULT false,
    new_connections_enabled boolean NOT NULL DEFAULT true,
    profile_edits_enabled boolean NOT NULL DEFAULT true,
    uploads_enabled boolean NOT NULL DEFAULT true,
    pending_requests integer NOT NULL DEFAULT 200 CHECK (pending_requests BETWEEN 0 AND 200),
    follows integer NOT NULL DEFAULT 5000 CHECK (follows BETWEEN 0 AND 5000),
    reports_per_day integer NOT NULL DEFAULT 10 CHECK (reports_per_day BETWEEN 1 AND 20),
    tickets_per_day integer NOT NULL DEFAULT 5 CHECK (tickets_per_day BETWEEN 1 AND 10)
);
INSERT INTO convs.host_controls DEFAULT VALUES;
CREATE TABLE convs.staff_roles (
    account_id uuid PRIMARY KEY REFERENCES convs.accounts(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('moderator','operator'))
);
CREATE TABLE convs.moderation_cases (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES convs.accounts(id),
    target_id uuid REFERENCES convs.accounts(id),
    kind text NOT NULL CHECK (kind IN ('report','ticket','appeal')),
    category text NOT NULL CHECK (octet_length(category) BETWEEN 1 AND 64),
    request_key uuid NOT NULL,
    request_digest bytea NOT NULL CHECK (octet_length(request_digest)=32),
    evidence jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(evidence)='object'),
    body text NOT NULL DEFAULT '' CHECK (octet_length(body)<=4096),
    urgency integer NOT NULL DEFAULT 0 CHECK (urgency IN (0,1)),
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','dismissed','resolved')),
    assigned_to uuid REFERENCES convs.accounts(id),
    public_reply text NOT NULL DEFAULT '' CHECK (octet_length(public_reply)<=2048),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(owner_id,request_key),
    CHECK ((kind='report')=(target_id IS NOT NULL))
);
CREATE INDEX moderation_queue_idx ON convs.moderation_cases(urgency DESC,created_at,id) WHERE status='open';
CREATE INDEX moderation_owner_idx ON convs.moderation_cases(owner_id,created_at DESC,id);
CREATE TABLE convs.sanctions (
    id uuid PRIMARY KEY,
    case_id uuid NOT NULL UNIQUE REFERENCES convs.moderation_cases(id),
    target_id uuid NOT NULL REFERENCES convs.accounts(id),
    reviewer_id uuid NOT NULL REFERENCES convs.accounts(id),
    kind text NOT NULL CHECK (kind IN ('restrict','hide_profile','suspend')),
    reason text NOT NULL CHECK (octet_length(reason) BETWEEN 1 AND 2048),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    reversed_at timestamptz,
    CHECK (expires_at>created_at)
);
CREATE INDEX sanctions_target_idx ON convs.sanctions(target_id,kind,expires_at) WHERE reversed_at IS NULL;
ALTER TABLE convs.moderation_cases ADD COLUMN sanction_id uuid REFERENCES convs.sanctions(id);
ALTER TABLE convs.moderation_cases ADD CONSTRAINT appeal_sanction_check CHECK ((kind='appeal')=(sanction_id IS NOT NULL));
CREATE UNIQUE INDEX one_appeal_per_sanction ON convs.moderation_cases(sanction_id) WHERE kind='appeal';

CREATE TABLE convs.moderation_audit (
    id uuid PRIMARY KEY,
    actor_id uuid,
    subject_id uuid,
    event text NOT NULL CHECK (octet_length(event) BETWEEN 1 AND 64),
    detail jsonb NOT NULL CHECK (jsonb_typeof(detail)='object'),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX moderation_audit_time_idx ON convs.moderation_audit(created_at DESC,id);

CREATE FUNCTION convs.has_sanction(account uuid, sanction_kind text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT EXISTS (SELECT 1 FROM convs.sanctions s WHERE s.target_id=account AND s.kind=sanction_kind
        AND s.reversed_at IS NULL AND s.expires_at>now());
$$;
CREATE FUNCTION convs.profile_available(account uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT NOT convs.has_sanction(account,'hide_profile') AND NOT convs.has_sanction(account,'suspend');
$$;
CREATE OR REPLACE FUNCTION convs.can_see_field(owner_id uuid, reader_id uuid, field_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT coalesce((SELECT CASE
        WHEN owner_id=reader_id THEN true
        WHEN NOT convs.profile_available(owner_id) OR convs.has_sanction(reader_id,'suspend') OR convs.is_blocked(owner_id,reader_id) THEN false
        WHEN p.list_rules ? ('field:'||field_name) THEN convs.in_friend_list(owner_id,reader_id,p.list_rules->>('field:'||field_name))
        WHEN p.audiences->>field_name='public' THEN true
        WHEN p.audiences->>field_name='members' THEN reader_id IS NOT NULL
        WHEN p.audiences->>field_name='friends' THEN convs.are_friends(owner_id,reader_id)
        ELSE false END FROM convs.profiles p WHERE p.account_id=owner_id),false);
$$;
REVOKE ALL ON FUNCTION convs.has_sanction(uuid,text), convs.profile_available(uuid) FROM PUBLIC;
UPDATE convs.foundation SET schema_version=3 WHERE singleton;
