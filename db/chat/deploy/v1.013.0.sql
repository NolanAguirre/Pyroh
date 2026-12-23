BEGIN;

ALTER TABLE chatgpt.story_scenes
    ADD COLUMN IF NOT EXISTS direction public.citext;

COMMIT;
