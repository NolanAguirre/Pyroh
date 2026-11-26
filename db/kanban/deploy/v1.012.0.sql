BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- These expressions must match the TEXT casts in the candidate predicates.
CREATE INDEX card_title_trgm_idx
  ON kanban.card USING GIN ((title::TEXT) public.gin_trgm_ops);
CREATE INDEX card_description_trgm_idx
  ON kanban.card USING GIN ((description::TEXT) public.gin_trgm_ops);
CREATE INDEX card_comment_body_trgm_idx
  ON kanban.card_comment USING GIN ((body::TEXT) public.gin_trgm_ops);
CREATE INDEX comment_reply_body_trgm_idx
  ON kanban.comment_reply USING GIN ((body::TEXT) public.gin_trgm_ops);

CREATE FUNCTION kanban.search_items(
  search_query TEXT,
  search_board_id UUID,
  search_fields TEXT[],
  search_archived TEXT,
  search_limit INTEGER,
  search_offset INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
STRICT
SECURITY INVOKER
SET search_path = pg_catalog
SET pg_trgm.word_similarity_threshold = '0.5'
AS $$
DECLARE
  query_text TEXT;
  literal_pattern TEXT;
  result JSONB;
BEGIN
  query_text := pg_catalog.regexp_replace(search_query, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF query_text = '' THEN
    RAISE EXCEPTION 'search_query must not be blank' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.cardinality(search_fields) NOT BETWEEN 1 AND 3
    OR pg_catalog.array_ndims(search_fields) IS DISTINCT FROM 1
    OR pg_catalog.array_position(search_fields, NULL) IS NOT NULL
    OR NOT search_fields <@ ARRAY['title', 'description', 'comments']::TEXT[]
    OR pg_catalog.cardinality(search_fields) <> (
      SELECT pg_catalog.count(DISTINCT selected.field)
      FROM pg_catalog.unnest(search_fields) AS selected(field)
    ) THEN
    RAISE EXCEPTION 'search_fields must be a nonempty subset of title, description, comments without duplicates'
      USING ERRCODE = '22023';
  END IF;
  IF search_archived NOT IN ('active', 'archived', 'all') THEN
    RAISE EXCEPTION 'search_archived must be active, archived, or all' USING ERRCODE = '22023';
  END IF;
  IF search_limit NOT BETWEEN 1 AND 100 OR search_offset < 0 THEN
    RAISE EXCEPTION 'search_limit must be 1 through 100 and search_offset must be nonnegative'
      USING ERRCODE = '22023';
  END IF;

  -- Treat LIKE metacharacters as literal user text, including backslashes.
  literal_pattern := '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(
    query_text, E'\\', E'\\\\'), '%', E'\\%'), '_', E'\\_') || '%';

  WITH scoped_cards AS NOT MATERIALIZED (
    SELECT card.id, card.title, card.description
    FROM kanban.card AS card
    JOIN kanban.board_column AS board_column ON board_column.id = card.column_id
    WHERE board_column.board_id = search_board_id
      AND (search_archived = 'all'
        OR (search_archived = 'active' AND card.archived_at IS NULL)
        OR (search_archived = 'archived' AND card.archived_at IS NOT NULL))
  ), candidates AS (
    SELECT card.id AS card_id, 'title'::TEXT AS field, 3 AS field_priority,
      card.title::TEXT AS body, NULL::UUID AS comment_id, NULL::UUID AS reply_id
    FROM scoped_cards AS card
    WHERE 'title' = ANY(search_fields)
      AND (card.title::TEXT ILIKE literal_pattern ESCAPE E'\\'
        OR card.title::TEXT OPERATOR(public.%>) query_text)
    UNION ALL
    SELECT card.id, 'description', 2, card.description::TEXT, NULL::UUID, NULL::UUID
    FROM scoped_cards AS card
    WHERE 'description' = ANY(search_fields)
      AND (card.description::TEXT ILIKE literal_pattern ESCAPE E'\\'
        OR card.description::TEXT OPERATOR(public.%>) query_text)
    UNION ALL
    SELECT card.id, 'comments', 1, card_comment.body::TEXT, card_comment.id, NULL::UUID
    FROM kanban.card_comment AS card_comment
    JOIN scoped_cards AS card ON card.id = card_comment.card_id
    WHERE 'comments' = ANY(search_fields)
      AND (card_comment.body::TEXT ILIKE literal_pattern ESCAPE E'\\'
        OR card_comment.body::TEXT OPERATOR(public.%>) query_text)
    UNION ALL
    SELECT card.id, 'comments', 1, reply.body::TEXT, card_comment.id, reply.id
    FROM kanban.comment_reply AS reply
    JOIN kanban.card_comment AS card_comment ON card_comment.id = reply.comment_id
    JOIN scoped_cards AS card ON card.id = card_comment.card_id
    WHERE 'comments' = ANY(search_fields)
      AND (reply.body::TEXT ILIKE literal_pattern ESCAPE E'\\'
        OR reply.body::TEXT OPERATOR(public.%>) query_text)
  ), evidence AS MATERIALIZED (
    SELECT candidates.*,
      pg_catalog.strpos(pg_catalog.lower(body), pg_catalog.lower(query_text)) AS literal_position,
      public.word_similarity(query_text, body) AS word_score
    FROM candidates
  ), ranked_cards AS (
    -- Literal matches outrank fuzzy matches; titles win within either group.
    -- A complete title match wins over other literal matches. Repeated comments
    -- do not inflate relevance: each card uses its single strongest match.
    SELECT card_id, pg_catalog.max(
      CASE WHEN field = 'title' AND pg_catalog.lower(body) = pg_catalog.lower(query_text) THEN 20
        WHEN literal_position > 0 THEN 10 ELSE 0 END
      + field_priority * 2 + word_score
    ) AS relevance
    FROM evidence
    GROUP BY card_id
  ), page_candidates AS MATERIALIZED (
    SELECT card_id, relevance
    FROM ranked_cards
    ORDER BY relevance DESC, card_id
    LIMIT (search_limit + 1) OFFSET search_offset
  ), page AS MATERIALIZED (
    SELECT card_id, relevance
    FROM page_candidates
    ORDER BY relevance DESC, card_id
    LIMIT search_limit
  ), page_evidence AS (
    SELECT evidence.*,
      pg_catalog.row_number() OVER (
        PARTITION BY evidence.card_id, evidence.field
        ORDER BY (evidence.literal_position > 0) DESC, evidence.word_score DESC,
          evidence.comment_id NULLS FIRST, evidence.reply_id NULLS FIRST
      ) AS field_rank
    FROM evidence
    JOIN page ON page.card_id = evidence.card_id
  ), best_evidence AS MATERIALIZED (
    -- At most one excerpt per selected field, including the best comment/reply.
    SELECT * FROM page_evidence WHERE field_rank = 1
  ), excerpts AS (
    SELECT best_evidence.*,
      CASE WHEN literal_position > 0 THEN GREATEST(1, literal_position - 48)
        ELSE fuzzy_excerpt.start_position END AS start_position
    FROM best_evidence
    LEFT JOIN LATERAL (
      -- Score overlapping windows throughout long text, only for returned cards.
      -- This locates fuzzy evidence near the end as well as the beginning.
      SELECT window_start AS start_position
      FROM pg_catalog.generate_series(1, pg_catalog.length(best_evidence.body), 64) AS windows(window_start)
      WHERE best_evidence.literal_position = 0
      ORDER BY public.word_similarity(query_text,
        pg_catalog.substr(best_evidence.body, window_start, 320)) DESC, window_start
      LIMIT 1
    ) AS fuzzy_excerpt ON TRUE
  ), card_evidence AS (
    SELECT card_id,
      pg_catalog.jsonb_agg(field ORDER BY field_priority DESC) AS matched_fields,
      pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'field', field,
        'text', pg_catalog.substr(body, start_position, 320),
        'startOffset', start_position - 1,
        'truncatedStart', start_position > 1,
        'truncatedEnd', start_position + 320 <= pg_catalog.length(body),
        'commentId', comment_id,
        'replyId', reply_id
      ) ORDER BY field_priority DESC) AS snippets
    FROM excerpts
    GROUP BY card_id
  ), items AS (
    SELECT page.relevance, card.id,
      pg_catalog.jsonb_build_object(
        'id', card.id,
        'title', card.title,
        'board', pg_catalog.jsonb_build_object('id', board.id, 'title', board.title),
        'column', pg_catalog.jsonb_build_object('id', board_column.id, 'title', board_column.title),
        'parent', CASE
          WHEN card.parent_id IS NULL THEN NULL
          WHEN parent.id IS NULL THEN pg_catalog.jsonb_build_object('id', card.parent_id)
          ELSE pg_catalog.jsonb_build_object(
            'id', parent.id, 'title', parent.title, 'epic', parent.epic,
            'archivedAt', parent.archived_at,
            'column', pg_catalog.jsonb_build_object('id', parent.column_id, 'title', parent.column_title)
          ) END,
        'epic', card.epic,
        'archivedAt', card.archived_at,
        'matchedFields', card_evidence.matched_fields,
        'snippets', card_evidence.snippets
      ) AS item
    FROM page
    JOIN kanban.card AS card ON card.id = page.card_id
    JOIN kanban.board_column AS board_column ON board_column.id = card.column_id
    JOIN kanban.board AS board ON board.id = board_column.board_id
    JOIN card_evidence ON card_evidence.card_id = card.id
    LEFT JOIN (
      SELECT parent_card.id, parent_card.title, parent_card.epic, parent_card.archived_at,
        parent_column.id AS column_id, parent_column.title AS column_title
      FROM kanban.card AS parent_card
      JOIN kanban.board_column AS parent_column ON parent_column.id = parent_card.column_id
      WHERE parent_column.board_id = search_board_id
    ) AS parent ON parent.id = card.parent_id
  )
  SELECT pg_catalog.jsonb_build_object(
    'boardId', search_board_id,
    'items', COALESCE((SELECT pg_catalog.jsonb_agg(item ORDER BY relevance DESC, id) FROM items), '[]'::JSONB),
    'next', CASE WHEN (SELECT pg_catalog.count(*) FROM page_candidates) > search_limit
      THEN pg_catalog.jsonb_build_object('offset', search_offset::BIGINT + search_limit)
      ELSE NULL END
  ) INTO result;

  RETURN result;
END;
$$;

COMMENT ON FUNCTION kanban.search_items(TEXT, UUID, TEXT[], TEXT, INTEGER, INTEGER)
  IS E'@name searchItems\nSearch cards on one board, including epics and children. STRICT arguments are required. Comments includes replies. Excerpts contain at most 320 characters per matched field; offsets count characters from zero. Missing boards return an empty page. Cross-board parents expose only their ID.';

-- Match existing API execution grants, including deployments without PUBLIC access.
DO $$
DECLARE
  permission RECORD;
  role_name TEXT;
BEGIN
  FOR permission IN
    SELECT acl.grantee
    FROM pg_catalog.pg_proc AS routine
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
    ) AS acl
    WHERE routine.oid = 'kanban.search_items(TEXT, UUID, TEXT[], TEXT, INTEGER, INTEGER)'::pg_catalog.regprocedure
      AND acl.grantee <> routine.proowner
  LOOP
    role_name := CASE WHEN permission.grantee = 0 THEN 'PUBLIC'
      ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(permission.grantee)) END;
    EXECUTE pg_catalog.format(
      'REVOKE ALL ON FUNCTION kanban.search_items(TEXT, UUID, TEXT[], TEXT, INTEGER, INTEGER) FROM %s', role_name);
  END LOOP;
  FOR permission IN
    SELECT acl.grantee, acl.is_grantable
    FROM pg_catalog.pg_proc AS routine
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      COALESCE(routine.proacl, pg_catalog.acldefault('f', routine.proowner))
    ) AS acl
    WHERE routine.oid = 'kanban.move_card(UUID, UUID, UUID)'::pg_catalog.regprocedure
      AND acl.privilege_type = 'EXECUTE'
  LOOP
    role_name := CASE WHEN permission.grantee = 0 THEN 'PUBLIC'
      ELSE pg_catalog.quote_ident(pg_catalog.pg_get_userbyid(permission.grantee)) END;
    EXECUTE pg_catalog.format(
      'GRANT EXECUTE ON FUNCTION kanban.search_items(TEXT, UUID, TEXT[], TEXT, INTEGER, INTEGER) TO %s%s',
      role_name, CASE WHEN permission.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END);
  END LOOP;
END;
$$;

COMMIT;
