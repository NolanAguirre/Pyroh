BEGIN;

ALTER TABLE chatgpt.account_settings
    ADD COLUMN IF NOT EXISTS default_model public.citext;

ALTER TABLE chatgpt.account_settings
    ADD COLUMN IF NOT EXISTS default_reasoning_effort public.citext DEFAULT 'medium';

DO $migration$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
        WHERE conrelid = 'chatgpt.account_settings'::REGCLASS
          AND conname = 'account_settings_default_reasoning_effort_fkey'
    ) THEN
        ALTER TABLE chatgpt.account_settings
            ADD CONSTRAINT account_settings_default_reasoning_effort_fkey
            FOREIGN KEY (default_reasoning_effort) REFERENCES chatgpt.reasoning_efforts (name);
    END IF;
END;
$migration$;

COMMIT;
