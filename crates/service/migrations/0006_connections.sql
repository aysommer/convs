CREATE TABLE convs.friendships (
    low_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    high_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    requested_by uuid NOT NULL,
    accepted boolean NOT NULL DEFAULT false,
    PRIMARY KEY (low_id, high_id),
    CHECK (low_id < high_id),
    CHECK (requested_by IN (low_id, high_id))
);
CREATE INDEX friendships_high_idx ON convs.friendships(high_id, low_id);
CREATE INDEX friendships_outgoing_idx ON convs.friendships(requested_by) WHERE NOT accepted;
CREATE TABLE convs.follows (
    actor_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    target_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (actor_id, target_id),
    CHECK (actor_id <> target_id)
);
CREATE INDEX follows_target_idx ON convs.follows(target_id, actor_id);
CREATE TABLE convs.blocks (
    actor_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    target_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (actor_id, target_id),
    CHECK (actor_id <> target_id)
);
CREATE INDEX blocks_target_idx ON convs.blocks(target_id, actor_id);
CREATE TABLE convs.mutes (
    actor_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    target_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (actor_id, target_id),
    CHECK (actor_id <> target_id)
);
CREATE TABLE convs.dismissed_people (
    actor_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    target_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (actor_id, target_id),
    CHECK (actor_id <> target_id)
);
CREATE TABLE convs.friend_lists (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (octet_length(name) BETWEEN 1 AND 120),
    UNIQUE (owner_id, name)
);
CREATE INDEX friend_lists_owner_idx ON convs.friend_lists(owner_id);
CREATE TABLE convs.friend_list_members (
    list_id uuid NOT NULL REFERENCES convs.friend_lists(id) ON DELETE CASCADE,
    member_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE,
    PRIMARY KEY (list_id, member_id)
);
CREATE INDEX friend_list_members_member_idx ON convs.friend_list_members(member_id, list_id);
ALTER TABLE convs.profiles ADD COLUMN list_rules jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(list_rules)='object');

CREATE FUNCTION convs.are_friends(a uuid,b uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT EXISTS (SELECT 1 FROM convs.friendships
        WHERE low_id=least(a,b) AND high_id=greatest(a,b) AND accepted);
$$;
CREATE FUNCTION convs.is_blocked(a uuid,b uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT EXISTS (SELECT 1 FROM convs.blocks
        WHERE (actor_id=a AND target_id=b) OR (actor_id=b AND target_id=a));
$$;
CREATE FUNCTION convs.in_friend_list(owner_id uuid, reader_id uuid, list_id text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT convs.are_friends(owner_id,reader_id) AND NOT convs.is_blocked(owner_id,reader_id)
        AND EXISTS (SELECT 1 FROM convs.friend_lists l JOIN convs.friend_list_members m ON m.list_id=l.id
            WHERE l.owner_id=$1 AND l.id::text=$3 AND m.member_id=$2);
$$;
CREATE FUNCTION convs.can_see_field(owner_id uuid, reader_id uuid, field_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT coalesce((SELECT CASE
        WHEN owner_id=reader_id THEN true
        WHEN convs.is_blocked(owner_id,reader_id) THEN false
        WHEN p.list_rules ? ('field:'||field_name) THEN convs.in_friend_list(owner_id,reader_id,p.list_rules->>('field:'||field_name))
        WHEN p.audiences->>field_name='public' THEN true
        WHEN p.audiences->>field_name='members' THEN reader_id IS NOT NULL
        WHEN p.audiences->>field_name='friends' THEN convs.are_friends(owner_id,reader_id)
        ELSE false END FROM convs.profiles p WHERE p.account_id=owner_id),false);
$$;
REVOKE ALL ON FUNCTION convs.are_friends(uuid,uuid), convs.is_blocked(uuid,uuid), convs.in_friend_list(uuid,uuid,text), convs.can_see_field(uuid,uuid,text) FROM PUBLIC;

UPDATE convs.foundation SET schema_version=2 WHERE singleton;
