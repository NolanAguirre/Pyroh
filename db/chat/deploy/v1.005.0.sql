BEGIN;

ALTER TABLE chatgpt.conversations
    ADD COLUMN IF NOT EXISTS forked_from_id UUID REFERENCES chatgpt.conversations (id),
    ADD COLUMN IF NOT EXISTS provider_state JSONB NOT NULL DEFAULT '{}'::JSONB;

CREATE INDEX IF NOT EXISTS conversations_forked_from_id_idx
    ON chatgpt.conversations (forked_from_id);

COMMIT;
