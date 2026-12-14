BEGIN;

CREATE TABLE IF NOT EXISTS chatgpt.account_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES chatgpt.accounts (id),
    session_id UUID NOT NULL REFERENCES chatgpt.local_sessions (id),
    granted_by_session_id UUID NOT NULL REFERENCES chatgpt.local_sessions (id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (session_id, account_id)
);

CREATE INDEX IF NOT EXISTS account_grants_account_id_idx
    ON chatgpt.account_grants (account_id);

CREATE TABLE IF NOT EXISTS chatgpt.pairing_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES chatgpt.accounts (id),
    session_id UUID NOT NULL REFERENCES chatgpt.local_sessions (id),
    redeemed_by_session_id UUID REFERENCES chatgpt.local_sessions (id),
    secret_hash public.citext UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    redeemed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS pairing_codes_account_id_session_id_idx
    ON chatgpt.pairing_codes (account_id, session_id);

CREATE TABLE IF NOT EXISTS chatgpt.pairing_limits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    key_hash public.citext UNIQUE NOT NULL,
    attempts INTEGER NOT NULL CHECK (attempts > 0),
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS pairing_limits_updated_at_idx
    ON chatgpt.pairing_limits (updated_at);

COMMIT;
