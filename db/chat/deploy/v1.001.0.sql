BEGIN;

CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

CREATE TABLE IF NOT EXISTS chatgpt.local_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    active_account_id UUID,
    token_hash public.citext UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS chatgpt.accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES chatgpt.local_sessions (id),
    subject public.citext NOT NULL,
    client_id public.citext UNIQUE NOT NULL,
    email public.citext,
    label public.citext NOT NULL,
    plan_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_constraint
        WHERE conrelid = 'chatgpt.local_sessions'::REGCLASS
          AND conname = 'local_sessions_active_account_id_fkey'
    ) THEN
        ALTER TABLE chatgpt.local_sessions
            ADD CONSTRAINT local_sessions_active_account_id_fkey
            FOREIGN KEY (active_account_id) REFERENCES chatgpt.accounts (id);
    END IF;
END;
$migration$;

CREATE TABLE IF NOT EXISTS chatgpt.roles (
    name public.citext PRIMARY KEY
);

INSERT INTO chatgpt.roles (name)
VALUES ('user'), ('assistant'), ('developer')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS chatgpt.message_statuses (
    name public.citext PRIMARY KEY
);

INSERT INTO chatgpt.message_statuses (name)
VALUES ('pending'), ('streaming'), ('completed'), ('incomplete'), ('failed'), ('interrupted')
ON CONFLICT (name) DO NOTHING;

CREATE TABLE IF NOT EXISTS chatgpt.conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES chatgpt.accounts (id),
    title public.citext NOT NULL DEFAULT 'New conversation',
    model public.citext NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS chatgpt.messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES chatgpt.conversations (id),
    role public.citext NOT NULL REFERENCES chatgpt.roles (name),
    status public.citext NOT NULL REFERENCES chatgpt.message_statuses (name),
    content public.citext NOT NULL DEFAULT '',
    error public.citext,
    provider_response JSONB,
    usage JSONB,
    sequence BIGINT GENERATED ALWAYS AS IDENTITY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS local_sessions_active_account_id_idx
    ON chatgpt.local_sessions (active_account_id);

CREATE INDEX IF NOT EXISTS local_sessions_expires_at_idx
    ON chatgpt.local_sessions (expires_at);

CREATE INDEX IF NOT EXISTS accounts_session_id_created_at_id_idx
    ON chatgpt.accounts (session_id, created_at, id);

CREATE INDEX IF NOT EXISTS conversations_account_id_created_at_id_idx
    ON chatgpt.conversations (account_id, created_at, id);

CREATE INDEX IF NOT EXISTS messages_conversation_id_sequence_idx
    ON chatgpt.messages (conversation_id, sequence);

COMMIT;
