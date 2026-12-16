BEGIN;

CREATE TABLE credentials.identity_kinds (
    name public.citext PRIMARY KEY
);

INSERT INTO credentials.identity_kinds (name) VALUES ('service'), ('admin');

-- Provision hashes only, with a different random 32-byte token per principal.
CREATE TABLE credentials.identities (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    kind public.citext NOT NULL REFERENCES credentials.identity_kinds (name),
    principal public.citext NOT NULL UNIQUE CHECK (principal::TEXT ~ '^[a-z][a-z0-9._:-]{0,127}$'),
    token_hash BYTEA NOT NULL UNIQUE CHECK (OCTET_LENGTH(token_hash) = 32),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

ALTER TABLE credentials.grants
    ADD COLUMN is_default BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT is_default OR operation = 'use');

CREATE UNIQUE INDEX grants_one_default
    ON credentials.grants (principal, provider_id, purpose)
    WHERE is_default AND revoked_at IS NULL AND NOT deleted AND NOT test;

CREATE TABLE credentials.audit_actions (
    name public.citext PRIMARY KEY
);

INSERT INTO credentials.audit_actions (name) SELECT name FROM credentials.operations;
INSERT INTO credentials.audit_actions (name) VALUES ('bind'), ('request'), ('identity_change'), ('grant_change');

-- Retain historical IDs even after a credential is removed. No payload or free-form detail.
CREATE TABLE credentials.audit (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    action public.citext NOT NULL REFERENCES credentials.audit_actions (name),
    identity_id UUID,
    grant_id UUID,
    credential_id UUID,
    succeeded BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CLOCK_TIMESTAMP(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE FUNCTION credentials.audit_policy_change() RETURNS TRIGGER
LANGUAGE plpgsql AS $body$
DECLARE
    affected_id UUID;
BEGIN
    affected_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
    IF TG_TABLE_NAME = 'identities' THEN
        INSERT INTO credentials.audit (action, identity_id, succeeded)
            VALUES ('identity_change', affected_id, TRUE);
    ELSE
        INSERT INTO credentials.audit (action, grant_id, succeeded)
            VALUES ('grant_change', affected_id, TRUE);
    END IF;
    RETURN NULL;
END
$body$;

CREATE TRIGGER audit_identity_change AFTER INSERT OR UPDATE OR DELETE ON credentials.identities
    FOR EACH ROW EXECUTE FUNCTION credentials.audit_policy_change();
CREATE TRIGGER audit_grant_change AFTER INSERT OR UPDATE OR DELETE ON credentials.grants
    FOR EACH ROW EXECUTE FUNCTION credentials.audit_policy_change();

REVOKE ALL ON credentials.identity_kinds, credentials.identities, credentials.audit_actions, credentials.audit FROM PUBLIC;
GRANT SELECT, UPDATE (updated_at) ON credentials.identities TO harness_credentials_store;
GRANT INSERT (action, identity_id, grant_id, credential_id, succeeded)
    ON credentials.audit TO harness_credentials_store;

COMMIT;
