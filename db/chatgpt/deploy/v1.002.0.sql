BEGIN;

ALTER TABLE chatgpt.conversations
    ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS conversations_account_id_archived_updated_at_idx
    ON chatgpt.conversations (account_id, archived, updated_at);

COMMIT;
