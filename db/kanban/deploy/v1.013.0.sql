BEGIN;

SELECT pg_catalog.pg_advisory_xact_lock(628193, 1);
-- Fail promptly on a busy database instead of waiting behind a writer holding a table lock.
-- Retry deployment when writes have drained. This also makes the baseline atomic.
LOCK TABLE kanban.board, kanban.board_column, kanban.card, kanban.card_comment,
  kanban.comment_reply, kanban.users, kanban.epic_row, kanban.card_attachment
  IN ACCESS EXCLUSIVE MODE NOWAIT;

CREATE SCHEMA kanban_integration;
REVOKE ALL ON SCHEMA kanban_integration FROM PUBLIC;

CREATE TABLE kanban_integration.entity_type (
  value public.citext PRIMARY KEY
);
INSERT INTO kanban_integration.entity_type(value)
VALUES ('board'), ('column'), ('card'), ('comment'), ('reply'), ('user'), ('epic_row'), ('attachment');

CREATE TABLE kanban_integration.operation (
  value public.citext PRIMARY KEY
);
INSERT INTO kanban_integration.operation(value) VALUES ('snapshot'), ('insert'), ('update'), ('delete');

CREATE TABLE kanban_integration.event (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  position BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  transaction_id BIGINT NOT NULL DEFAULT pg_catalog.txid_current(),
  entity_type public.citext NOT NULL REFERENCES kanban_integration.entity_type(value),
  entity_id UUID NOT NULL,
  operation public.citext NOT NULL REFERENCES kanban_integration.operation(value),
  before_data JSONB,
  after_data JSONB,
  changed_fields JSONB NOT NULL,
  redacted_fields JSONB NOT NULL,
  context_before JSONB NOT NULL,
  context_after JSONB NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE TABLE kanban_integration.plugin (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  plugin_id public.citext NOT NULL UNIQUE,
  position BIGINT NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  last_error public.citext,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

CREATE TABLE kanban_integration.mapping (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  plugin_id public.citext NOT NULL REFERENCES kanban_integration.plugin(plugin_id),
  entity_type public.citext NOT NULL REFERENCES kanban_integration.entity_type(value),
  entity_id UUID NOT NULL,
  value JSONB NOT NULL,
  UNIQUE (plugin_id, entity_type, entity_id)
);

CREATE TABLE kanban_integration.state (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  plugin_id public.citext NOT NULL REFERENCES kanban_integration.plugin(plugin_id),
  key public.citext NOT NULL,
  value JSONB NOT NULL,
  UNIQUE (plugin_id, key)
);

-- Safe tombstones survive every cascade in this transaction, including SET CONSTRAINTS ALL IMMEDIATE.
-- The next deleting transaction removes committed tombstones from its predecessor.
CREATE TABLE kanban_integration.deleted_row (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  transaction_id BIGINT NOT NULL,
  entity_type public.citext NOT NULL REFERENCES kanban_integration.entity_type(value),
  entity_id UUID NOT NULL,
  data JSONB NOT NULL,
  UNIQUE (transaction_id, entity_type, entity_id)
);

CREATE FUNCTION kanban_integration.safe_row(entity_type TEXT, data JSONB)
RETURNS JSONB LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE WHEN data IS NULL THEN NULL ELSE COALESCE(pg_catalog.jsonb_object_agg(item.key, item.value), '{}'::JSONB) END
  FROM pg_catalog.jsonb_each(data) AS item
  WHERE item.key = ANY (CASE entity_type
    WHEN 'board' THEN ARRAY['id', 'title', 'external_id', 'created_at']
    WHEN 'column' THEN ARRAY['id', 'board_id', 'title', 'position']
    WHEN 'card' THEN ARRAY['id', 'column_id', 'parent_id', 'author_id', 'title', 'description', 'position', 'epic', 'archived_at', 'created_at']
    WHEN 'comment' THEN ARRAY['id', 'card_id', 'author_id', 'body', 'created_at']
    WHEN 'reply' THEN ARRAY['id', 'comment_id', 'author_id', 'body', 'created_at']
    WHEN 'user' THEN ARRAY['id', 'name', 'created_at']
    WHEN 'epic_row' THEN ARRAY['id', 'board_id', 'epic_id', 'position', 'created_at']
    WHEN 'attachment' THEN ARRAY['id', 'card_id', 'filename', 'size', 'content_type', 'expires_at', 'uploaded_at', 'completed_at', 'created_at']
    ELSE ARRAY[]::TEXT[] END)
$$;

CREATE FUNCTION kanban_integration.row_data(target_type TEXT, target_id UUID, include_deleted BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  target_table TEXT;
  result JSONB;
BEGIN
  IF target_id IS NULL THEN RETURN NULL; END IF;
  target_table := CASE target_type
    WHEN 'board' THEN 'board' WHEN 'column' THEN 'board_column' WHEN 'card' THEN 'card'
    WHEN 'comment' THEN 'card_comment' WHEN 'reply' THEN 'comment_reply' WHEN 'user' THEN 'users'
    WHEN 'epic_row' THEN 'epic_row' WHEN 'attachment' THEN 'card_attachment' END;
  IF target_table IS NULL THEN RAISE EXCEPTION 'Unknown integration entity type: %', target_type; END IF;
  EXECUTE pg_catalog.format('SELECT kanban_integration.safe_row($1, pg_catalog.to_jsonb(source)) FROM kanban.%I AS source WHERE id = $2', target_table)
    INTO result USING target_type, target_id;
  IF result IS NULL AND include_deleted THEN
    SELECT deleted_row.data INTO result FROM kanban_integration.deleted_row
    WHERE transaction_id = pg_catalog.txid_current() AND entity_type = target_type AND entity_id = target_id;
  END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION kanban_integration.row_context(target_type TEXT, data JSONB, include_deleted BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  board_data JSONB;
  column_data JSONB;
  card_data JSONB;
  comment_data JSONB;
  parent_data JSONB;
  author_data JSONB;
BEGIN
  IF data IS NOT NULL THEN
    IF target_type = 'board' THEN board_data := data;
    ELSIF target_type = 'column' THEN column_data := data;
    ELSIF target_type = 'card' THEN card_data := data;
    ELSIF target_type = 'comment' THEN comment_data := data;
    ELSIF target_type = 'reply' THEN
      comment_data := kanban_integration.row_data('comment', (data->>'comment_id')::UUID, include_deleted);
    ELSIF target_type = 'attachment' THEN
      card_data := kanban_integration.row_data('card', (data->>'card_id')::UUID, include_deleted);
    ELSIF target_type = 'epic_row' THEN
      card_data := kanban_integration.row_data('card', (data->>'epic_id')::UUID, include_deleted);
      board_data := kanban_integration.row_data('board', (data->>'board_id')::UUID, include_deleted);
    ELSIF target_type = 'user' THEN author_data := data;
    END IF;
    IF comment_data IS NOT NULL THEN
      card_data := kanban_integration.row_data('card', (comment_data->>'card_id')::UUID, include_deleted);
    END IF;
    IF card_data IS NOT NULL THEN
      column_data := kanban_integration.row_data('column', (card_data->>'column_id')::UUID, include_deleted);
      parent_data := kanban_integration.row_data('card', (card_data->>'parent_id')::UUID, include_deleted);
    END IF;
    IF column_data IS NOT NULL AND board_data IS NULL THEN
      board_data := kanban_integration.row_data('board', (column_data->>'board_id')::UUID, include_deleted);
    END IF;
    IF target_type <> 'user' THEN
      author_data := kanban_integration.row_data('user', (COALESCE(data->>'author_id', card_data->>'author_id'))::UUID, include_deleted);
    END IF;
  END IF;
  RETURN pg_catalog.jsonb_build_object('board', board_data, 'column', column_data,
    'card', card_data, 'comment', comment_data, 'parent', parent_data, 'author', author_data);
END;
$$;

CREATE TABLE kanban_integration.before_context (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  transaction_id BIGINT NOT NULL,
  entity_type public.citext NOT NULL REFERENCES kanban_integration.entity_type(value),
  entity_id UUID NOT NULL,
  context JSONB NOT NULL,
  UNIQUE (transaction_id, entity_type, entity_id)
);

CREATE FUNCTION kanban_integration.remember_before() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  safe JSONB;
BEGIN
  safe := kanban_integration.safe_row(TG_ARGV[0], pg_catalog.to_jsonb(OLD));
  IF TG_OP = 'DELETE' THEN
    DELETE FROM kanban_integration.deleted_row WHERE transaction_id <> pg_catalog.txid_current();
    INSERT INTO kanban_integration.deleted_row(transaction_id, entity_type, entity_id, data)
    VALUES (pg_catalog.txid_current(), TG_ARGV[0], OLD.id, safe)
    ON CONFLICT (transaction_id, entity_type, entity_id) DO UPDATE SET data = EXCLUDED.data;
  END IF;
  INSERT INTO kanban_integration.before_context(transaction_id, entity_type, entity_id, context)
  VALUES (pg_catalog.txid_current(), TG_ARGV[0], OLD.id, kanban_integration.row_context(TG_ARGV[0], safe, TRUE))
  ON CONFLICT (transaction_id, entity_type, entity_id) DO UPDATE SET context = EXCLUDED.context;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION kanban_integration.capture() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  old_raw JSONB;
  new_raw JSONB;
  old_safe JSONB;
  new_safe JSONB;
  changed JSONB;
  redacted JSONB;
  previous_context JSONB;
BEGIN
  IF TG_OP <> 'INSERT' THEN old_raw := pg_catalog.to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN new_raw := pg_catalog.to_jsonb(NEW); END IF;
  DELETE FROM kanban_integration.before_context
  WHERE transaction_id = pg_catalog.txid_current() AND entity_type = TG_ARGV[0]
    AND entity_id = COALESCE(NEW.id, OLD.id)
  RETURNING context INTO previous_context;
  -- JSONB compares string bytes, preserving case-only citext edits.
  IF old_raw IS NOT DISTINCT FROM new_raw THEN RETURN NULL; END IF;
  old_safe := kanban_integration.safe_row(TG_ARGV[0], old_raw);
  new_safe := kanban_integration.safe_row(TG_ARGV[0], new_raw);
  SELECT COALESCE(pg_catalog.jsonb_agg(fields.key ORDER BY fields.key), '[]'::JSONB) INTO changed
  FROM pg_catalog.jsonb_object_keys(COALESCE(old_raw, '{}'::JSONB) || COALESCE(new_raw, '{}'::JSONB)) AS fields(key)
  WHERE (old_raw->fields.key) IS DISTINCT FROM (new_raw->fields.key);
  SELECT COALESCE(pg_catalog.jsonb_agg(fields.key ORDER BY fields.key), '[]'::JSONB) INTO redacted
  FROM pg_catalog.jsonb_object_keys(COALESCE(old_raw, '{}'::JSONB) || COALESCE(new_raw, '{}'::JSONB)) AS fields(key)
  WHERE NOT ((COALESCE(old_safe, '{}'::JSONB) || COALESCE(new_safe, '{}'::JSONB)) ? fields.key);
  INSERT INTO kanban_integration.event(entity_type, entity_id, operation, before_data, after_data,
    changed_fields, redacted_fields, context_before, context_after)
  VALUES (TG_ARGV[0], COALESCE(NEW.id, OLD.id), pg_catalog.lower(TG_OP), old_safe, new_safe,
    changed, redacted, COALESCE(previous_context, kanban_integration.row_context(TG_ARGV[0], old_safe, TRUE)),
    kanban_integration.row_context(TG_ARGV[0], new_safe));
  RETURN NULL;
END;
$$;

CREATE FUNCTION kanban_integration.reject_truncate() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Use DELETE instead of TRUNCATE so integration changes are journaled';
END;
$$;

COMMENT ON FUNCTION kanban.lock_ordering() IS '@omit';

DO $$
DECLARE
  entity RECORD;
  source RECORD;
  safe JSONB;
  changed JSONB;
  redacted JSONB;
BEGIN
  FOR entity IN SELECT * FROM (VALUES
    ('user', 'users'), ('board', 'board'), ('column', 'board_column'), ('card', 'card'),
    ('comment', 'card_comment'), ('reply', 'comment_reply'), ('epic_row', 'epic_row'),
    ('attachment', 'card_attachment')
  ) AS entities(entity_type, table_name)
  LOOP
    -- Use the existing namespace and take the lock before any row lock or FK action.
    EXECUTE pg_catalog.format('CREATE TRIGGER integration_lock BEFORE INSERT OR UPDATE OR DELETE ON kanban.%I FOR EACH STATEMENT EXECUTE FUNCTION kanban.lock_ordering()', entity.table_name);
    EXECUTE pg_catalog.format('CREATE TRIGGER integration_no_truncate BEFORE TRUNCATE ON kanban.%I FOR EACH STATEMENT EXECUTE FUNCTION kanban_integration.reject_truncate()', entity.table_name);
    -- Alphabetically precedes existing delete_* triggers that remove attachments and epic rows.
    EXECUTE pg_catalog.format('CREATE TRIGGER aa_integration_remember BEFORE UPDATE OR DELETE ON kanban.%I FOR EACH ROW EXECUTE FUNCTION kanban_integration.remember_before(%L)', entity.table_name, entity.entity_type);
    EXECUTE pg_catalog.format('CREATE TRIGGER aa_integration_capture AFTER INSERT OR UPDATE OR DELETE ON kanban.%I FOR EACH ROW EXECUTE FUNCTION kanban_integration.capture(%L)', entity.table_name, entity.entity_type);
    FOR source IN EXECUTE pg_catalog.format('SELECT pg_catalog.to_jsonb(source) AS data FROM kanban.%I AS source ORDER BY id', entity.table_name)
    LOOP
      safe := kanban_integration.safe_row(entity.entity_type, source.data);
      SELECT pg_catalog.jsonb_agg(key ORDER BY key) INTO changed FROM pg_catalog.jsonb_object_keys(safe) AS fields(key);
      SELECT COALESCE(pg_catalog.jsonb_agg(key ORDER BY key), '[]'::JSONB) INTO redacted
        FROM pg_catalog.jsonb_object_keys(source.data) AS fields(key) WHERE NOT (safe ? key);
      INSERT INTO kanban_integration.event(entity_type, entity_id, operation, after_data,
        changed_fields, redacted_fields, context_before, context_after)
      VALUES (entity.entity_type, (safe->>'id')::UUID, 'snapshot', safe, changed, redacted,
        kanban_integration.row_context(entity.entity_type, NULL), kanban_integration.row_context(entity.entity_type, safe));
    END LOOP;
  END LOOP;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA kanban_integration FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA kanban_integration FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA kanban_integration FROM PUBLIC;

-- Preserve explicitly granted application roles without exposing the schema to PUBLIC.
DO $$
DECLARE
  permission RECORD;
  role_name TEXT;
BEGIN
  FOR permission IN
    SELECT DISTINCT acl.grantee
    FROM pg_catalog.pg_class AS relation
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(relation.relacl, pg_catalog.acldefault('r', relation.relowner))
    ) AS acl
    WHERE relation.oid = 'kanban.card'::pg_catalog.regclass
      AND acl.privilege_type = 'SELECT' AND acl.grantee <> 0 AND acl.grantee <> relation.relowner
  LOOP
    role_name := pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(permission.grantee));
    EXECUTE pg_catalog.format('GRANT USAGE ON SCHEMA kanban_integration TO %s', role_name);
    EXECUTE pg_catalog.format('GRANT SELECT ON TABLE kanban_integration.event TO %s', role_name);
    EXECUTE pg_catalog.format('GRANT SELECT, INSERT, UPDATE ON TABLE kanban_integration.plugin, kanban_integration.mapping, kanban_integration.state TO %s', role_name);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION kanban_integration.safe_row(TEXT, JSONB), kanban_integration.row_data(TEXT, UUID, BOOLEAN), kanban_integration.row_context(TEXT, JSONB, BOOLEAN) TO %s', role_name);
  END LOOP;
END;
$$;

COMMIT;
