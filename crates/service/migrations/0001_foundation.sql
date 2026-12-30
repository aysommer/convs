CREATE SCHEMA IF NOT EXISTS convs;

CREATE TABLE convs.foundation (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    schema_version integer NOT NULL CHECK (schema_version > 0),
    initialized_at timestamptz NOT NULL DEFAULT current_timestamp
);

INSERT INTO convs.foundation (schema_version) VALUES (1);
