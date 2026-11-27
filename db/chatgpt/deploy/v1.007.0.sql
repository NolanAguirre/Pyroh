BEGIN;

CREATE TABLE IF NOT EXISTS chatgpt.reasoning_efforts (
    name public.citext PRIMARY KEY
);

INSERT INTO chatgpt.reasoning_efforts (name)
VALUES ('low'), ('medium'), ('high'), ('xhigh')
ON CONFLICT (name) DO NOTHING;

ALTER TABLE chatgpt.conversations
    ADD COLUMN IF NOT EXISTS reasoning_effort public.citext NOT NULL DEFAULT 'medium';

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conrelid = 'chatgpt.conversations'::REGCLASS
          AND conname = 'conversations_reasoning_effort_fkey'
    ) THEN
        ALTER TABLE chatgpt.conversations
            ADD CONSTRAINT conversations_reasoning_effort_fkey
            FOREIGN KEY (reasoning_effort) REFERENCES chatgpt.reasoning_efforts (name);
    END IF;
END;
$migration$;

COMMIT;
