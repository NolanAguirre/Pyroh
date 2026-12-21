BEGIN;

SELECT pg_catalog.pg_advisory_xact_lock(628193, 1);

CREATE FUNCTION kanban.maintain_epic_archive() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND NEW.archived_at IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM kanban.card AS parent
      WHERE parent.id = NEW.parent_id AND parent.archived_at IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Restore the epic before adding or restoring a task under it';
    END IF;
  ELSIF NEW.epic AND NEW.parent_id IS NULL AND NEW.archived_at IS NOT NULL THEN
    UPDATE kanban.card
    SET archived_at = NEW.archived_at
    WHERE parent_id = NEW.id AND archived_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER maintain_epic_archive
  AFTER INSERT OR UPDATE OF archived_at, parent_id ON kanban.card
  FOR EACH ROW EXECUTE FUNCTION kanban.maintain_epic_archive();

UPDATE kanban.card AS task
SET archived_at = CURRENT_TIMESTAMP
FROM kanban.card AS parent
WHERE task.parent_id = parent.id AND task.archived_at IS NULL
  AND parent.epic AND parent.archived_at IS NOT NULL;

COMMIT;
