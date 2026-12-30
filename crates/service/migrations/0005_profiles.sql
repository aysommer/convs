CREATE TABLE convs.profiles (
    account_id uuid PRIMARY KEY REFERENCES convs.accounts(id) ON DELETE CASCADE,
    fields jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(fields)='object'),
    audiences jsonb NOT NULL DEFAULT '{"display_name":"members"}' CHECK (jsonb_typeof(audiences)='object'),
    interactions jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(interactions)='object'),
    guest_visible boolean NOT NULL DEFAULT false,
    directory_visible boolean NOT NULL DEFAULT false,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
    settings jsonb NOT NULL DEFAULT '{"theme":"light","message_alerts":true,"social_alerts":true}' CHECK (jsonb_typeof(settings)='object'),
    settings_revision bigint NOT NULL DEFAULT 1 CHECK (settings_revision>0)
);
CREATE TABLE convs.profile_handles (
    handle text PRIMARY KEY CHECK (handle ~ '^[a-z0-9_]{3,32}$'),
    account_id uuid NOT NULL REFERENCES convs.accounts(id) ON DELETE CASCADE
);
CREATE INDEX profile_handles_account_idx ON convs.profile_handles(account_id);
CREATE INDEX profile_directory_idx ON convs.profiles(account_id) WHERE directory_visible;

INSERT INTO convs.profiles(account_id) SELECT id FROM convs.accounts;
INSERT INTO convs.profile_handles(handle,account_id) SELECT handle,id FROM convs.accounts;

CREATE FUNCTION convs.initialize_profile() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    INSERT INTO convs.profiles(account_id) VALUES(NEW.id);
    INSERT INTO convs.profile_handles(handle,account_id) VALUES(NEW.handle,NEW.id);
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION convs.initialize_profile() FROM PUBLIC;
CREATE TRIGGER initialize_profile AFTER INSERT ON convs.accounts
FOR EACH ROW EXECUTE FUNCTION convs.initialize_profile();
