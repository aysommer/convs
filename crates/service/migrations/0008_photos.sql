CREATE TABLE convs.albums (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES convs.accounts ON DELETE CASCADE,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
    description text NOT NULL CHECK (char_length(description)<=1000),
    audience text NOT NULL CHECK (audience IN ('private','friends','members')),
    comments boolean NOT NULL,
    position integer NOT NULL CHECK (position BETWEEN 0 AND 9999),
    cover uuid,
    revision bigint NOT NULL DEFAULT 1,
    UNIQUE (owner_id,id)
);
CREATE TABLE convs.photos (
    request_id uuid NOT NULL,
    UNIQUE(owner_id,request_id),
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL,
    album_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    caption text NOT NULL DEFAULT '' CHECK (char_length(caption)<=1000),
    alt text NOT NULL DEFAULT '' CHECK (char_length(alt)<=500),
    revision bigint NOT NULL DEFAULT 1,
    FOREIGN KEY (owner_id,album_id) REFERENCES convs.albums(owner_id,id) ON DELETE CASCADE,
    UNIQUE (owner_id,id)
);
CREATE INDEX photos_album_idx ON convs.photos(album_id,created_at DESC,id);
CREATE INDEX photo_purge_idx ON convs.photos(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE TABLE convs.album_grants (
    album_id uuid NOT NULL REFERENCES convs.albums ON DELETE CASCADE,
    reader_id uuid NOT NULL REFERENCES convs.accounts ON DELETE CASCADE,
    PRIMARY KEY (album_id,reader_id)
);
CREATE TABLE convs.saved_photos (
    account_id uuid NOT NULL REFERENCES convs.accounts ON DELETE CASCADE,
    photo_id uuid NOT NULL REFERENCES convs.photos ON DELETE CASCADE,
    PRIMARY KEY (account_id,photo_id)
);
CREATE TABLE convs.portraits (
    owner_id uuid PRIMARY KEY,
    photo_id uuid NOT NULL,
    object_id uuid NOT NULL UNIQUE,
    FOREIGN KEY (owner_id,photo_id) REFERENCES convs.photos(owner_id,id) ON DELETE CASCADE
);

-- Every projection, saved reference and byte request applies the same live policy.
CREATE FUNCTION convs.album_visible(a convs.albums, reader uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT reader IS NOT NULL AND NOT convs.has_sanction(reader,'suspend') AND
 (reader=a.owner_id OR (convs.profile_available(a.owner_id)
 AND NOT convs.is_blocked(a.owner_id,reader)
 AND (EXISTS (SELECT FROM convs.album_grants g WHERE g.album_id=a.id AND g.reader_id=reader)
 OR (convs.can_see_field(a.owner_id,reader,'albums') AND
 (a.audience='members' OR (a.audience='friends' AND convs.are_friends(a.owner_id,reader)))))));
$$;
REVOKE ALL ON FUNCTION convs.album_visible(convs.albums,uuid) FROM PUBLIC;
