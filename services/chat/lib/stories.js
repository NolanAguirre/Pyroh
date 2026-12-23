import { randomUUID } from 'node:crypto'
import { failure, logUnexpectedError, publicError, requireUuid } from './errors.js'
import { REASONING_EFFORTS } from './conversations.js'
import { defaultEffort, modelProvider } from './modelCatalog.js'
import { generateStory } from './storyGeneration.js'

const conflict = () => failure(409, 'The story changed or is already running. Reload the conversation and try again.')
const checkRevision = revision => {
  if (!Number.isInteger(revision) || revision < 0 || revision > 2147483647) throw failure(400, 'A story revision is required')
}

const directionText = value => {
  if (typeof value !== 'string' || value.length > 16000 || value.includes('\0')) throw failure(400, 'Use up to 16000 characters per direction.')
  return value
}

const roadmap = beats => {
  if (!Array.isArray(beats) || beats.length > 200) throw failure(400, 'Use up to 200 story beats.')
  const ids = new Set()
  let length = 0
  return beats.map(beat => {
    const id = requireUuid(beat?.id).toLowerCase()
    if (ids.has(id)) throw failure(400, 'Each beat needs a unique ID.')
    ids.add(id)
    const text = beat.text
    if (typeof text !== 'string' || !text.trim() || text.includes('\0') || text.length > 2000) throw failure(400, 'Enter 1 to 2000 characters per beat.')
    length += text.length
    if (length > 32000) throw failure(400, 'Use up to 32000 characters for the skeleton.')
    return { id, text }
  })
}

export const createStories = ({ pool, sessions, store, provider, oauth, claude }) => {
  const running = new Map()
  let stopping = false
  const initialize = () => pool.query(`
    UPDATE chatgpt.conversations
    SET story_active_id = NULL, story_revision = story_revision + 1,
        story_error = 'Story generation was interrupted. Try again.'
    WHERE story_active_id IS NOT NULL
  `)

  const read = async (account, id) => {
    const { rows } = await pool.query(`
      SELECT c.story_enabled AS enabled, c.story_revision AS revision,
             c.story_skeleton AS skeleton, c.story_directions AS standing_directions,
             c.story_active_id AS active_id, c.story_error AS error,
             COALESCE(JSONB_AGG(JSONB_BUILD_OBJECT('id', s.id, 'prose', s.prose,
               'direction', s.direction, 'beats', s.completed_beat_ids) ORDER BY s.revision)
               FILTER (WHERE s.id IS NOT NULL), '[]'::JSONB) AS manuscript
      FROM chatgpt.conversations AS c
      LEFT JOIN chatgpt.story_scenes AS s ON s.conversation_id = c.id AND NOT s.deleted
      WHERE c.id = $1 AND c.account_id = $2 AND NOT c.deleted
      GROUP BY c.id
    `, [requireUuid(id), account.id])
    if (!rows.length) throw failure(404, 'Conversation not found')
    const { enabled, revision, skeleton, standing_directions, active_id, error, manuscript } = rows[0]
    const completed = new Set(manuscript.flatMap(scene => scene.beats))
    return {
      enabled, revision, skeleton, standing_directions, active_id, error,
      scenes: manuscript.map(({ id, prose, direction }) => ({ id, prose, direction })),
      completed_beat_ids: skeleton.map(beat => beat.id).filter(id => completed.has(id))
    }
  }

  const save = async (account, id, body) => {
    checkRevision(body.revision)
    if (typeof body.enabled !== 'boolean') throw failure(400, 'Choose a story mode setting.')
    const result = await pool.query(`
      UPDATE chatgpt.conversations
      SET story_enabled = $4, story_skeleton = $5, story_directions = $6,
          story_revision = story_revision + 1, story_error = NULL, updated_at = NOW()
      WHERE id = $1 AND account_id = $2 AND story_revision = $3 AND NOT deleted AND story_active_id IS NULL
        AND (
          (story_skeleton = $5::JSONB AND story_directions::TEXT = $6::public.citext::TEXT)
          OR NOT EXISTS (
            SELECT 1 FROM chatgpt.story_scenes AS s WHERE s.conversation_id = $1 AND NOT s.deleted
          )
        )
    `, [requireUuid(id), account.id, body.revision, body.enabled, JSON.stringify(roadmap(body.skeleton)), directionText(body.standing_directions)])
    if (!result.rowCount) throw conflict()
    return read(account, id)
  }

  const release = async (account, id, activeId, error) => {
    const result = await pool.query(`
      UPDATE chatgpt.conversations
      SET story_active_id = NULL, story_error = $4, story_revision = story_revision + 1, updated_at = NOW()
      WHERE id = $1 AND account_id = $2 AND story_active_id = $3
    `, [id, account.id, activeId, error])
    return result.rowCount
  }

  const cancel = async (account, id, body) => {
    const activeId = requireUuid(body.active_id).toLowerCase()
    if (!await release(account, requireUuid(id), activeId, null)) throw conflict()
    running.get(activeId)?.controller.abort()
    return read(account, id)
  }

  const run = async ({ account, id, story, model, effort, direction, controller }) => {
    const { signal } = controller
    const timer = setTimeout(() => controller.abort(), 15 * 60 * 1000)
    try {
      signal.throwIfAborted()
      await provider.requireModel(account, model, effort)
      signal.throwIfAborted()
      const scene = await generateStory({ provider, oauth, claude, account, model, effort, signal, direction,
        skeleton: story.skeleton, scenes: story.scenes, standing_directions: story.standing_directions,
        completed_beat_ids: story.completed_beat_ids })
      await sessions.account(account.access_session_id, account.id)
      signal.throwIfAborted()
      // The claim and scene are consumed in one statement. A cancelled claim inserts nothing.
      await pool.query(`
        WITH finished AS (
          UPDATE chatgpt.conversations
          SET story_active_id = NULL, story_revision = story_revision + 1,
              model = $5, reasoning_effort = $6, updated_at = NOW(),
              title = CASE WHEN title = 'New conversation' AND NOT COALESCE((provider_state->>'custom_title')::BOOLEAN, FALSE)
                           THEN $7 ELSE title END
          WHERE id = $1 AND account_id = $2 AND story_active_id = $3 AND story_revision = $4
            AND story_enabled AND NOT deleted
          RETURNING id, story_revision
        )
        INSERT INTO chatgpt.story_scenes (id, conversation_id, revision, prose, completed_beat_ids, direction)
        SELECT $3, id, story_revision, $8, $9, $10 FROM finished
      `, [id, account.id, story.active_id, story.revision, model, effort,
        scene.prose.trim().replace(/\s+/g, ' ').slice(0, 80), scene.prose, scene.completed_beat_ids, direction])
    } catch (error) {
      if (!signal.aborted) logUnexpectedError(error, { boundary: 'story', action: 'continue' })
      await release(account, id, story.active_id, signal.aborted ? 'Story generation was interrupted. Try again.' : publicError(error))
    } finally {
      clearTimeout(timer)
    }
  }

  const start = async (account, id, body) => {
    checkRevision(body.revision)
    const direction = directionText(body.direction ?? '')
    const hasSettings = body.skeleton !== undefined || body.standing_directions !== undefined
    const skeleton = hasSettings ? JSON.stringify(roadmap(body.skeleton)) : null
    const standing = hasSettings ? directionText(body.standing_directions) : null
    const conversation = await store.get(account.id, id)
    const model = body.model ?? conversation.model
    if (typeof model !== 'string' || !model || model.length > 200) throw failure(400, 'Choose a model from the model catalog.')
    const switching = model !== conversation.model && modelProvider(model) === 'venice'
    const effort = body.reasoning_effort ?? (switching ? defaultEffort(model) : conversation.reasoning_effort) ?? defaultEffort(model)
    if (!REASONING_EFFORTS.includes(effort)) throw failure(400, 'Choose a reasoning effort.')
    if (stopping) throw failure(503, 'The service is stopping')
    const activeId = randomUUID()
    const controller = new AbortController()
    const untrack = oauth.track(account.id, controller)
    const cleanup = () => {
      running.delete(activeId)
      untrack()
    }
    const job = { controller, accountId: account.id, provider: modelProvider(model) }
    running.set(activeId, job)
    try {
      const claim = await pool.query(`
        UPDATE chatgpt.conversations
        SET story_enabled = TRUE, story_active_id = $4,
            story_skeleton = COALESCE($5::JSONB, story_skeleton),
            story_directions = COALESCE($6::public.citext, story_directions),
            story_revision = story_revision + 1, story_error = NULL, updated_at = NOW()
        WHERE id = $1 AND account_id = $2 AND story_revision = $3 AND NOT deleted
          AND story_active_id IS NULL
          AND ($5::JSONB IS NULL OR NOT EXISTS (
            SELECT 1 FROM chatgpt.story_scenes AS s WHERE s.conversation_id = $1 AND NOT s.deleted
          ))
      `, [id, account.id, body.revision, activeId, skeleton, standing])
      if (!claim.rowCount) throw conflict()
      const story = await read(account, id)
      if (story.active_id !== activeId) throw conflict()
      job.done = run({ account, id, story, model, effort, direction, controller })
        .catch(error => logUnexpectedError(error, { boundary: 'story', action: 'release' }))
        .finally(cleanup)
      return story
    } catch (error) {
      cleanup()
      await release(account, id, activeId, 'Story generation was interrupted. Try again.')
      throw error
    }
  }

  const cancelProvider = (accountId, providerName) => {
    for (const job of running.values()) {
      if (job.accountId === accountId && job.provider === providerName) job.controller.abort()
    }
  }

  const stop = async () => {
    stopping = true
    for (const job of running.values()) job.controller.abort()
    await Promise.all([...running.values()].map(job => job.done))
  }

  return { initialize, read, save, start, cancel, cancelProvider, stop }
}
