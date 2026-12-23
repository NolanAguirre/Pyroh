BEGIN;

ALTER TABLE chatgpt.conversations
    ADD COLUMN story_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN story_revision INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN story_skeleton JSONB NOT NULL DEFAULT '[]'::JSONB,
    ADD COLUMN story_directions public.citext NOT NULL DEFAULT '',
    ADD COLUMN story_active_id UUID,
    ADD COLUMN story_error public.citext;

CREATE TABLE chatgpt.story_scenes (
    id UUID PRIMARY KEY,
    conversation_id UUID NOT NULL REFERENCES chatgpt.conversations (id),
    revision INTEGER NOT NULL,
    prose public.citext NOT NULL CHECK (LENGTH(BTRIM(prose)) > 0),
    completed_beat_ids UUID[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deleted BOOLEAN NOT NULL DEFAULT FALSE,
    test BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (conversation_id, revision)
);

COMMIT;
