BEGIN;

ALTER TABLE main.vision_mode_setting
  ADD COLUMN complete_vision INTEGER NOT NULL DEFAULT 0 CHECK (complete_vision IN (0, 1));

COMMIT;
