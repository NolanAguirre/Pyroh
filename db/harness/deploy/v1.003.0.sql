BEGIN;

-- Machine-wide settings for the recursive Vision mode. One row only.
-- SQLite foreign keys cannot be schema-qualified.
CREATE TABLE IF NOT EXISTS main.vision_mode_setting (
  id TEXT PRIMARY KEY,
  implementer_provider TEXT COLLATE NOCASE NOT NULL REFERENCES provider (name),
  implementer_model TEXT COLLATE NOCASE NOT NULL,
  cycle_count INTEGER NOT NULL DEFAULT 3 CHECK (cycle_count BETWEEN 1 AND 20),
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);

CREATE UNIQUE INDEX IF NOT EXISTS main.vision_mode_setting_single_idx ON vision_mode_setting ((1));

INSERT INTO main.vision_mode_setting (id, implementer_provider, implementer_model, cycle_count, created_at)
SELECT
  LOWER(
    HEX(RANDOMBLOB(4)) || '-' || HEX(RANDOMBLOB(2)) || '-4' || SUBSTR(HEX(RANDOMBLOB(2)), 2) || '-' ||
    SUBSTR('89ab', 1 + (ABS(RANDOM()) % 4), 1) || SUBSTR(HEX(RANDOMBLOB(2)), 2) || '-' || HEX(RANDOMBLOB(6))
  ),
  'codex',
  'gpt-6-astra',
  3,
  CAST(STRFTIME('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM main.vision_mode_setting);

COMMIT;
