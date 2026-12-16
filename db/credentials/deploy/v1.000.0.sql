BEGIN;

CREATE SCHEMA IF NOT EXISTS credentials;
REVOKE ALL ON SCHEMA credentials FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

CREATE TABLE IF NOT EXISTS credentials.providers (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    name public.citext NOT NULL UNIQUE CHECK (name::TEXT ~ '^[a-z][a-z0-9_-]{0,63}$'),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS credentials.accounts (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    provider_id UUID NOT NULL REFERENCES credentials.providers (id),
    label public.citext NOT NULL CHECK (LENGTH(BTRIM(label)) > 0),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (provider_id, id)
);

CREATE TABLE IF NOT EXISTS credentials.operations (
    name public.citext PRIMARY KEY
);

INSERT INTO credentials.operations (name)
VALUES ('add'), ('replace'), ('rotate'), ('revoke'), ('remove'), ('metadata'), ('use'), ('rewrap')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS credentials.grants (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    provider_id UUID NOT NULL REFERENCES credentials.providers (id),
    account_id UUID NOT NULL,
    operation public.citext NOT NULL REFERENCES credentials.operations (name),
    principal public.citext NOT NULL CHECK (principal::TEXT ~ '^[a-z][a-z0-9._:-]{0,127}$'),
    purpose public.citext NOT NULL CHECK (purpose::TEXT ~ '^[a-z][a-z0-9._:-]{0,127}$'),
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (provider_id, account_id) REFERENCES credentials.accounts (provider_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS grants_active_scope
    ON credentials.grants (principal, account_id, purpose, operation)
    WHERE revoked_at IS NULL AND NOT deleted AND NOT test;

CREATE TABLE IF NOT EXISTS credentials.credentials (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES credentials.accounts (id),
    purpose public.citext NOT NULL CHECK (purpose::TEXT ~ '^[a-z][a-z0-9._:-]{0,127}$'),
    revision INTEGER NOT NULL CHECK (revision > 0),
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE UNIQUE INDEX IF NOT EXISTS credentials_active_scope
    ON credentials.credentials (account_id, purpose)
    WHERE revoked_at IS NULL AND NOT deleted AND NOT test;

CREATE TABLE IF NOT EXISTS credentials.credential_versions (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    credential_id UUID NOT NULL REFERENCES credentials.credentials (id),
    operation public.citext NOT NULL REFERENCES credentials.operations (name)
        CHECK (operation IN ('add', 'replace', 'rotate')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    key_id BYTEA NOT NULL CHECK (OCTET_LENGTH(key_id) = 32),
    nonce BYTEA NOT NULL CHECK (OCTET_LENGTH(nonce) = 12),
    ciphertext BYTEA NOT NULL CHECK (OCTET_LENGTH(ciphertext) BETWEEN 1 AND 65536),
    auth_tag BYTEA NOT NULL CHECK (OCTET_LENGTH(auth_tag) = 16),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (credential_id, revision),
    UNIQUE (key_id, nonce)
);

REVOKE ALL ON ALL TABLES IN SCHEMA credentials FROM PUBLIC;

DO $migration$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'harness_credentials_store') THEN
        CREATE ROLE harness_credentials_store NOLOGIN;
    END IF;
END
$migration$;

GRANT USAGE ON SCHEMA credentials TO harness_credentials_store;
-- PostgreSQL requires an updatable column for FOR SHARE. Keep policy fields read-only.
GRANT SELECT, UPDATE (updated_at) ON credentials.providers, credentials.accounts, credentials.grants
    TO harness_credentials_store;
GRANT SELECT, INSERT, DELETE, UPDATE (revision, revoked_at, updated_at)
    ON credentials.credentials TO harness_credentials_store;
GRANT SELECT, INSERT, DELETE, UPDATE (key_id, nonce, ciphertext, auth_tag, updated_at)
    ON credentials.credential_versions TO harness_credentials_store;

COMMIT;
