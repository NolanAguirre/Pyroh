BEGIN;

CREATE FUNCTION kanban.review_blocker(
  blocker_comment_id UUID,
  review_author_id UUID,
  review_action public.citext,
  review_feedback public.citext
)
RETURNS kanban.card_comment
LANGUAGE plpgsql VOLATILE STRICT
SET search_path = pg_catalog
AS $$
DECLARE
  blocker kanban.card_comment;
  response kanban.card_comment;
  decision public.citext;
  reason public.citext;
  feedback public.citext := BTRIM(review_feedback::TEXT, E' \t\n\r');
  heading public.citext;
  reason_limit INTEGER;
BEGIN
  CASE review_action::TEXT
    WHEN 'keep' THEN
      IF feedback::TEXT = '' THEN
        RAISE EXCEPTION 'Add feedback to keep this blocker open.';
      END IF;
      decision := 'Kept open';
    WHEN 'resolve' THEN decision := 'Resolved';
    WHEN 'unmark' THEN decision := 'Not a blocker';
    ELSE RAISE EXCEPTION 'Unknown blocker decision.';
  END CASE;

  SELECT * INTO blocker FROM kanban.card_comment
  WHERE id = blocker_comment_id AND is_blocker AND NOT blocker_resolved
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This blocker is no longer open. Refresh the board to see the latest changes.';
  END IF;

  IF review_action::TEXT <> 'keep' THEN
    UPDATE kanban.card_comment
    SET is_blocker = review_action::TEXT = 'resolve',
        blocker_resolved = review_action::TEXT = 'resolve'
    WHERE id = blocker.id;
  END IF;

  -- Run Epic loads top-level comments. Keep the full response and reference
  -- the source in case a long reason needs to be shortened.
  heading := 'Blocker review — ' || decision::TEXT || E'\nOriginal comment ' || blocker.id::TEXT || E'\n';
  reason := COALESCE(NULLIF(BTRIM(blocker.blocker_reason::TEXT), ''), blocker.body::TEXT);
  IF feedback::TEXT <> '' THEN
    feedback := E'\n\nUser feedback\n' || feedback::TEXT;
  END IF;
  reason_limit := 20000 - LENGTH(heading::TEXT) - LENGTH(feedback::TEXT);
  IF reason_limit < 1 THEN
    RAISE EXCEPTION 'Feedback is too long for a card comment.';
  END IF;
  IF LENGTH(reason::TEXT) > reason_limit THEN
    reason := LEFT(reason::TEXT, reason_limit - 1) || '…';
  END IF;

  INSERT INTO kanban.card_comment (card_id, author_id, body)
  VALUES (blocker.card_id, review_author_id, heading::TEXT || reason::TEXT || feedback::TEXT)
  RETURNING * INTO response;
  RETURN response;
END;
$$;

COMMIT;
