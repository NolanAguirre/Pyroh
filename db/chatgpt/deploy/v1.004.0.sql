BEGIN;

CREATE TABLE IF NOT EXISTS chatgpt.workspaces (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES chatgpt.accounts (id),
    name public.citext NOT NULL CHECK (LENGTH(BTRIM(name::TEXT)) BETWEEN 1 AND 80 AND name <> '_default' AND name::TEXT = BTRIM(name::TEXT) AND name::TEXT !~ '[[:cntrl:]]'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (id, account_id),
    UNIQUE (account_id, name)
);

ALTER TABLE chatgpt.conversations
    ADD COLUMN IF NOT EXISTS workspace_id UUID;

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conrelid = 'chatgpt.conversations'::REGCLASS
          AND conname = 'conversations_workspace_account_fkey'
    ) THEN
        ALTER TABLE chatgpt.conversations
            ADD CONSTRAINT conversations_workspace_account_fkey
            FOREIGN KEY (workspace_id, account_id) REFERENCES chatgpt.workspaces (id, account_id);
    END IF;
END;
$migration$;

CREATE INDEX IF NOT EXISTS conversations_account_workspace_updated_idx
    ON chatgpt.conversations (account_id, workspace_id, archived, pinned DESC, updated_at DESC, id)
    WHERE NOT deleted;

COMMIT;
