BEGIN;

ALTER TABLE main.session ADD COLUMN mode TEXT;
ALTER TABLE main.session ADD COLUMN composer_started INTEGER CHECK (composer_started IN (0, 1));
ALTER TABLE main.session ADD COLUMN parent_session_id TEXT COLLATE NOCASE;
ALTER TABLE main.session ADD COLUMN child_kind TEXT;
ALTER TABLE main.session ADD COLUMN source_session_id TEXT COLLATE NOCASE;
ALTER TABLE main.session ADD COLUMN parent_workspace_id TEXT COLLATE NOCASE;
ALTER TABLE main.session ADD COLUMN parent_session_name TEXT;
ALTER TABLE main.session ADD COLUMN total_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE main.session ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE main.session ADD COLUMN epic_execution_workspace_id TEXT COLLATE NOCASE;
ALTER TABLE main.session ADD COLUMN epic_job TEXT;

UPDATE main.session
SET
  mode = json_extract(data, '$.mode'),
  composer_started = CASE
    WHEN json_type(data, '$.composerStarted') = 'true' THEN 1
    WHEN json_type(data, '$.composerStarted') = 'false' THEN 0
    ELSE NULL
  END,
  parent_session_id = json_extract(data, '$.parentSessionId'),
  child_kind = json_extract(data, '$.childKind'),
  source_session_id = json_extract(data, '$.sourceSessionId'),
  parent_workspace_id = json_extract(data, '$.parentWorkspaceId'),
  parent_session_name = json_extract(data, '$.parentSessionName'),
  total_tokens = COALESCE(CAST(json_extract(data, '$.totals.tokens.total') AS INTEGER), 0),
  duration_ms = COALESCE(CAST(json_extract(data, '$.totals.durationMs') AS INTEGER), 0),
  epic_execution_workspace_id = json_extract(data, '$.epicJob.executionWorkspaceId'),
  epic_job = CASE
    WHEN json_type(data, '$.epicJob') = 'object' THEN json_patch('{}', json_object(
      'executionId', json_extract(data, '$.epicJob.executionId'),
      'ticketId', json_extract(data, '$.epicJob.ticketId'),
      'preparationSessionId', json_extract(data, '$.epicJob.preparationSessionId'),
      'executionWorkspaceId', json_extract(data, '$.epicJob.executionWorkspaceId'),
      'epicTitle', json_extract(data, '$.epicJob.epicTitle')
    ))
    ELSE NULL
  END
WHERE json_valid(data) = 1;

CREATE INDEX IF NOT EXISTS main.session_parent_session_id_idx
  ON session (parent_session_id)
  WHERE parent_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS main.session_epic_execution_workspace_id_idx
  ON session (epic_execution_workspace_id)
  WHERE epic_execution_workspace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS main.session_archived_status_updated_idx
  ON session (archived, status, updated_at, created_at);

COMMIT;
