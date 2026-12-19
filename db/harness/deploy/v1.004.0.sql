BEGIN;

CREATE TABLE IF NOT EXISTS main.council_outcome (
  name TEXT PRIMARY KEY
);

INSERT OR IGNORE INTO main.council_outcome (name) VALUES
  ('approve'),
  ('defer'),
  ('deny');

-- Preserve each final proposal, even when several members proposed the same idea.
CREATE TABLE IF NOT EXISTS main.council_decision (
  id TEXT PRIMARY KEY,
  outcome TEXT NOT NULL REFERENCES council_outcome (name),
  workspace_id TEXT NOT NULL,
  idea_id TEXT NOT NULL,
  cycle_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  proposal_id TEXT NOT NULL,
  proposer_id TEXT,
  text_key TEXT NOT NULL,
  proposal_text TEXT NOT NULL,
  rationale TEXT NOT NULL,
  reason TEXT NOT NULL,
  votes TEXT NOT NULL,
  included INTEGER NOT NULL CHECK (included IN (0, 1)),
  is_current INTEGER NOT NULL CHECK (is_current IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (workspace_id, run_id, proposal_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS main.council_decision_current_idx
  ON council_decision (workspace_id, idea_id) WHERE is_current = 1;
CREATE INDEX IF NOT EXISTS main.council_decision_recent_idx
  ON council_decision (workspace_id, created_at DESC, idea_id) WHERE is_current = 1;
CREATE INDEX IF NOT EXISTS main.council_decision_text_idx
  ON council_decision (workspace_id, text_key, idea_id);
CREATE INDEX IF NOT EXISTS main.council_decision_discovery_idx
  ON council_decision (workspace_id, idea_id, cycle_key, proposer_id);
CREATE INDEX IF NOT EXISTS main.council_decision_deferred_idx
  ON council_decision (workspace_id, idea_id, cycle_key) WHERE outcome = 'defer';

COMMIT;
