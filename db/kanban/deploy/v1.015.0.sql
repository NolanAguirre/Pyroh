BEGIN;

SELECT pg_catalog.pg_advisory_xact_lock(628193, 1);
LOCK TABLE kanban.card_comment IN ACCESS EXCLUSIVE MODE NOWAIT;

ALTER TABLE kanban.card_comment
  ADD COLUMN is_blocker BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN blocker_resolved BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN blocker_execution_id UUID,
  ADD COLUMN blocker_reason public.citext,
  ADD CONSTRAINT card_comment_resolution_requires_blocker CHECK (is_blocker OR NOT blocker_resolved);

CREATE INDEX card_comment_open_blockers_idx ON kanban.card_comment(card_id, created_at, id)
  WHERE is_blocker AND NOT blocker_resolved;

-- These parsers exist only for the historical projection. Future receipts carry explicit metadata.
CREATE FUNCTION pg_temp.receipt_json(payload TEXT)
RETURNS JSONB LANGUAGE plpgsql IMMUTABLE STRICT AS $$
BEGIN
  RETURN payload::JSONB;
EXCEPTION WHEN data_exception OR program_limit_exceeded THEN
  RETURN NULL;
END;
$$;

CREATE FUNCTION pg_temp.receipt_digest(value TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE STRICT AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(value, 'UTF8')), 'hex')
$$;

-- Match epicBoard.commentOnce, including its fixed version and variant nibbles.
CREATE FUNCTION pg_temp.receipt_id(execution_id TEXT, item_id UUID, receipt_key TEXT)
RETURNS UUID LANGUAGE SQL IMMUTABLE STRICT AS $$
  SELECT (pg_catalog.substr(hex, 1, 12) || '4' || pg_catalog.substr(hex, 14, 3)
    || '8' || pg_catalog.substr(hex, 18, 15))::UUID
  FROM (SELECT pg_temp.receipt_digest(execution_id || ':' || item_id::TEXT || ':' || receipt_key) AS hex) AS digest
$$;

WITH comments AS (
  SELECT comment.id, comment.card_id, comment.created_at,
    pg_catalog.split_part(comment.body::TEXT, E'\n', 1) AS heading,
    pg_catalog.substr(comment.body::TEXT, pg_catalog.strpos(comment.body::TEXT, E'\n') + 1) AS payload
  FROM kanban.card_comment AS comment
  JOIN kanban.users AS author ON author.id = comment.author_id
  WHERE pg_catalog.lower(author.name::TEXT) = 'harness'
    AND comment.body::TEXT ~ E'^EPIC (PLAN|WORKER|BLOCKED|DONE)\n'
), parsed AS MATERIALIZED (
  SELECT comments.*, pg_temp.receipt_json(payload) AS data FROM comments
), receipts AS (
  SELECT parsed.*, data->>'executionId' AS execution_id, data->>'reason' AS reason
  FROM parsed
  WHERE data->>'executionId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND data->>'statusUrl' = '/api/epic-executions/' || (data->>'executionId')
), latest_plan AS (
  -- A replacement plan supersedes the entire earlier scope, even tickets it never launches.
  SELECT DISTINCT ON (card_id) card_id, execution_id, created_at
  FROM receipts
  WHERE heading = 'EPIC PLAN' AND data->>'preparationCommentId' = execution_id
    AND id = pg_temp.receipt_id(execution_id, card_id, 'plan')
  ORDER BY card_id, created_at DESC, id DESC
), latest_ticket AS (
  SELECT DISTINCT ON (r.card_id) r.id, r.card_id, r.execution_id, r.reason,
    r.heading = 'EPIC BLOCKED' AND NOT (r.data ? 'attempt') AS dedicated
  FROM receipts AS r
  JOIN kanban.card AS ticket ON ticket.id = r.card_id
  JOIN kanban.board_column AS col ON col.id = ticket.column_id
  JOIN latest_plan AS plan ON plan.card_id = ticket.parent_id AND plan.execution_id = r.execution_id
  WHERE ticket.archived_at IS NULL AND r.created_at >= plan.created_at
    AND col.title::TEXT !~* '^[[:space:]]*(done|complete|completed|finished)[[:space:]]*$'
    AND r.data->>'ticketId' = r.card_id::TEXT
    AND (
      (r.heading = 'EPIC BLOCKED' AND NOT (r.data ?| ARRAY['attempt', 'handoff', 'counts'])
        AND r.data->>'state' IN ('blocked', 'failed', 'paused')
        AND pg_catalog.jsonb_typeof(r.data->'reason') = 'string' AND r.reason ~ '[^[:space:]]'
        AND r.id = pg_temp.receipt_id(r.execution_id, r.card_id, 'blocked:' || pg_temp.receipt_digest(r.reason)))
      -- Later worker activity or a result retires the prior hold. A result is never itself a hold.
      OR (r.data->>'attempt' IN ('1', '2') AND (
        (r.heading IN ('EPIC DONE', 'EPIC BLOCKED')
          AND r.id = pg_temp.receipt_id(r.execution_id, r.card_id, 'result:' || (r.data->>'attempt')))
        OR (r.heading = 'EPIC WORKER' AND r.id IN (
          pg_temp.receipt_id(r.execution_id, r.card_id, 'intent:' || (r.data->>'attempt')),
          pg_temp.receipt_id(r.execution_id, r.card_id, 'run:' || (r.data->>'attempt'))))
      ))
    )
    AND NOT EXISTS (
      SELECT 1 FROM receipts AS done
      WHERE done.card_id = plan.card_id AND done.execution_id = plan.execution_id
        AND done.heading = 'EPIC DONE' AND done.data->>'state' IN ('completed', 'scope_completed')
        -- The status key hashes the original JSON summary before executionId was prepended.
        AND done.id = pg_temp.receipt_id(done.execution_id, done.card_id, 'status:' ||
          pg_temp.receipt_digest('{' || pg_catalog.substr(done.payload, pg_catalog.strpos(done.payload, ',') + 1)))
    )
  ORDER BY r.card_id, r.created_at DESC, r.id DESC
)
UPDATE kanban.card_comment AS comment
SET is_blocker = TRUE, blocker_execution_id = ticket.execution_id::UUID, blocker_reason = ticket.reason
FROM latest_ticket AS ticket
WHERE ticket.dedicated AND comment.id = ticket.id;

-- The running Linear worker may consume these events before it restarts. Record its no-op
-- receipts atomically, preserving the journal, other consumers and every plugin cursor.
INSERT INTO kanban_integration.state(plugin_id, key, value)
SELECT plugin.plugin_id, 'linear:event:' || event.id::TEXT,
  pg_catalog.jsonb_build_object(
    'eventId', event.id, 'position', event.position::TEXT, 'transactionId', event.transaction_id::TEXT,
    'entityType', event.entity_type, 'entityId', event.entity_id, 'operation', event.operation,
    'capturedAt', event.captured_at, 'completed', TRUE)
FROM kanban_integration.event AS event
CROSS JOIN kanban_integration.plugin AS plugin
WHERE plugin.plugin_id = 'linear' AND event.transaction_id = pg_catalog.txid_current()
  AND event.entity_type = 'comment' AND event.operation = 'update'
  AND event.changed_fields <@ '["is_blocker", "blocker_execution_id", "blocker_reason"]'::JSONB;

COMMIT;
