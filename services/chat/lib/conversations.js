import { randomUUID } from 'node:crypto'
import { failure, requireUuid } from './errors.js'
import { conversationReference, messageReference, decodeReference } from './references.js'

export const conversationState = (row, history = []) => {
  // ChatGPT requires stateless requests, including for chats previously saved in native mode.
  const state = { ...row.provider_state, mode: 'replay', previous_response_id: null, head_message_id: null }
  const latest = history.findLast(message => message.role === 'assistant' && message.status === 'completed')?.provider_response
  if (state.instructions === undefined && latest) state.instructions = latest.request_context?.instructions ?? latest.instructions ?? null
  if (state.tools === undefined && latest) state.tools = latest.request_context?.tools ?? (latest.tools?.length ? latest.tools : null)
  if (state.files_enabled === undefined && latest?.request_context) state.files_enabled = latest.request_context.files_enabled
  const activity = history.findLast(message => message.usage)
  const hit = history.findLast(message => message.usage?.input_tokens_details?.cached_tokens > 0)
  state.last_cache_activity_at ??= activity?.updated_at ?? null
  state.last_cache_hit_at ??= hit?.updated_at ?? null
  state.replay_limitations ??= history.some(message => message.role === 'assistant' && message.status === 'completed' && !Array.isArray(message.provider_response?.context_output))
    ? ['Older turns retain transcript text and file references, but may lack tool results and reasoning context.']
    : []
  return state
}

export const REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh']

export const publicConversation = row => {
  const state = conversationState(row)
  return {
    id: row.id,
    account_id: row.account_id,
    reference_id: conversationReference(row.id),
    workspace_id: row.workspace_id ?? null,
    title: row.title,
    model: row.model,
    reasoning_effort: row.reasoning_effort || 'medium',
    archived: Boolean(row.archived),
    pinned: Boolean(row.pinned),
    created_at: row.created_at,
    updated_at: row.updated_at,
    context_mode: state.mode,
    can_fork_native: false,
    previous_response_id: state.previous_response_id ?? null,
    forked_from_id: row.forked_from_id ?? null,
    forked_from_response_id: state.forked_from_response_id ?? null,
    fork_mode: state.fork_mode ?? null,
    last_cache_activity_at: state.last_cache_activity_at,
    last_cache_hit_at: state.last_cache_hit_at,
    replay_limitations: state.replay_limitations
  }
}
const publicActivity = (activity, active) => (activity || []).map(item => {
  if (active || item.status !== 'running') return item
  const error = item.name === 'fetch' ? 'The web fetch was interrupted.' : 'The operation was interrupted. Read the file before retrying a write.'
  return { ...item, status: 'interrupted', result: { ok: false, error } }
})

// A recovered turn can still have running child records from its last snapshot.
const childTranscripts = row => (row.provider_response?.subagents || []).map(child => {
  const interrupted = child.status === 'running' && row.status !== 'streaming'
  const status = interrupted ? 'interrupted' : child.status
  return {
    id: child.id,
    call_id: child.call_id,
    task: child.task,
    mode: child.mode,
    provider: child.provider,
    model: child.model,
    status,
    content: child.content,
    tool_activity: publicActivity(child.tool_activity, status === 'running'),
    usage: child.usage,
    started_at: child.started_at,
    completed_at: interrupted ? row.updated_at : child.completed_at,
    error: interrupted ? 'The file task was interrupted. Check saved changes before retrying.' : child.error,
    truncated: child.truncated
  }
})

export const publicMessage = row => ({
  id: row.id,
  reference_id: messageReference(row.id),
  role: row.role,
  content: row.content,
  attachments: ['user', 'assistant'].includes(row.role) ? (row.provider_response?.attachments || []).map(({ id, filename, size, mime, kind }) => ({ id, filename, size, mime, kind })) : [],
  status: row.status,
  created_at: row.created_at,
  tool_activity: publicActivity(row.provider_response?.tool_activity, row.status === 'streaming'),
  ...(row.error ? { error: row.error } : {})
})

const transcriptConversation = conversation => ({
  id: conversation.id,
  reference_id: conversationReference(conversation.id),
  workspace_id: conversation.workspace_id ?? null,
  title: conversation.title,
  model: conversation.model,
  created_at: conversation.created_at,
  updated_at: conversation.updated_at
})

const transcriptMessage = message => ({ ...publicMessage(message), sequence: message.sequence, updated_at: message.updated_at })

export const createConversations = (pool, workspaces) => {
  const get = async (accountId, id, connection = pool) => {
    requireUuid(id)
    const result = await connection.query('SELECT * FROM chatgpt.conversations WHERE id = $1 AND account_id = $2 AND NOT deleted', [id, accountId])
    if (!result.rows[0]) throw failure(404, 'Conversation not found')
    return result.rows[0]
  }
  const messages = async (id, connection = pool) => {
    const result = await connection.query('SELECT * FROM chatgpt.messages WHERE conversation_id = $1 AND NOT deleted ORDER BY sequence', [id])
    return result.rows
  }
  const list = async (accountId, archived = false, workspaceId = null) => {
    const scope = await workspaces.resolve(accountId, workspaceId)
    const result = await pool.query('SELECT * FROM chatgpt.conversations WHERE account_id = $1 AND archived = $2 AND workspace_id IS NOT DISTINCT FROM $3::UUID AND NOT deleted ORDER BY pinned DESC, updated_at DESC, id', [accountId, archived, scope])
    return result.rows.map(publicConversation)
  }
  const archive = async (accountId, id, archived) => {
    requireUuid(id)
    const result = await pool.query('UPDATE chatgpt.conversations SET archived = $3 WHERE id = $1 AND account_id = $2 AND NOT deleted RETURNING *', [id, accountId, archived])
    if (!result.rows[0]) throw failure(404, 'Conversation not found')
    return publicConversation(result.rows[0])
  }
  const pin = async (accountId, id, pinned) => {
    requireUuid(id)
    const result = await pool.query('UPDATE chatgpt.conversations SET pinned = $3 WHERE id = $1 AND account_id = $2 AND NOT deleted RETURNING *', [id, accountId, pinned])
    if (!result.rows[0]) throw failure(404, 'Conversation not found')
    return publicConversation(result.rows[0])
  }
  const create = async (accountId, model, workspaceId = null, reasoningEffort = 'medium') => {
    if (!REASONING_EFFORTS.includes(reasoningEffort)) throw failure(400, 'Choose a reasoning effort')
    const scope = await workspaces.resolve(accountId, workspaceId)
    const result = await pool.query('INSERT INTO chatgpt.conversations (id, account_id, workspace_id, model, reasoning_effort, provider_state) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *', [randomUUID(), accountId, scope, model, reasoningEffort, { mode: 'replay' }])
    return publicConversation(result.rows[0])
  }
  const rename = async (accountId, id, title) => {
    requireUuid(id)
    if (typeof title !== 'string' || !title.trim()) throw failure(400, 'Enter a chat title')
    const result = await pool.query(`UPDATE chatgpt.conversations SET title = $3, provider_state = COALESCE(provider_state, '{}'::JSONB) || '{"custom_title": true}'::JSONB WHERE id = $1 AND account_id = $2 AND NOT deleted RETURNING *`, [id, accountId, title.trim()])
    if (!result.rows[0]) throw failure(404, 'Conversation not found')
    return publicConversation(result.rows[0])
  }
  const fork = async (accountId, id, mode = 'replay') => {
    requireUuid(id)
    if (!['native', 'replay'].includes(mode)) throw failure(400, 'Fork mode must be native or replay')
    if (mode === 'native') throw failure(409, 'ChatGPT does not store responses. Use mode: replay to copy the available context.', 'native_fork_unavailable')
    const connection = await pool.connect()
    try {
      await connection.query('BEGIN')
      await get(accountId, id, connection)
      const lock = await connection.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', [`chatgpt.turn.${id}`])
      if (!lock.rows[0].acquired) throw failure(409, 'Wait for the response to finish before forking', 'conversation_busy')
      const source = await get(accountId, id, connection)
      if (source.workspace_id) {
        const workspace = await connection.query('SELECT id FROM chatgpt.workspaces WHERE id = $1 AND account_id = $2 AND NOT deleted', [source.workspace_id, accountId])
        if (!workspace.rows[0]) throw failure(404, 'Workspace not found')
      }
      const history = await messages(id, connection)
      if (history.some(message => ['pending', 'streaming'].includes(message.status))) throw failure(409, 'Wait for the response to finish before forking', 'conversation_busy')
      const state = conversationState(source, history)
      const forkId = randomUUID()
      const copies = history.map(message => ({ source_id: message.id, id: randomUUID() }))
      const nextState = {
        ...state,
        mode,
        fork_mode: mode,
        inherited_message_ids: copies.map(message => message.id),
        forked_from_response_id: source.provider_state?.previous_response_id ?? null,
        previous_response_id: null,
        head_message_id: null
      }
      const result = await connection.query('INSERT INTO chatgpt.conversations (id, account_id, workspace_id, forked_from_id, title, model, reasoning_effort, provider_state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *', [forkId, accountId, source.workspace_id, id, `${source.title} (fork)`, source.model, source.reasoning_effort, nextState])
      // Keep original timestamps: copying a transcript does not generate cache activity.
      await connection.query(`
        INSERT INTO chatgpt.messages (id, conversation_id, role, status, content, error, provider_response, usage, created_at, updated_at, test)
        SELECT copy.id, $1, message.role, message.status, message.content, message.error, message.provider_response, message.usage, message.created_at, message.updated_at, message.test
        FROM JSONB_TO_RECORDSET($2::JSONB) AS copy(source_id UUID, id UUID)
        JOIN chatgpt.messages AS message ON message.id = copy.source_id
        WHERE message.conversation_id = $3 AND NOT message.deleted
        ORDER BY message.sequence
      `, [forkId, JSON.stringify(copies), id])
      await connection.query('COMMIT')
      return publicConversation(result.rows[0])
    } catch (error) {
      await connection.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      connection.release()
    }
  }
  const detail = async (accountId, id) => {
    const conversation = await get(accountId, id)
    const history = await messages(id)
    return {
      conversation: publicConversation({ ...conversation, provider_state: conversationState(conversation, history) }),
      messages: history.map(row => ({ ...publicMessage(row), subagents: childTranscripts(row) }))
    }
  }
  const exported = async (accountId, id) => {
    const conversation = await get(accountId, id)
    const rows = await messages(id)
    return {
      exported_at: new Date().toISOString(),
      conversation: publicConversation(conversation),
      messages: rows.map(row => ({ ...publicMessage(row), updated_at: row.updated_at, provider_response: row.provider_response, usage: row.usage }))
    }
  }
  const transcript = async (accountId, id, workspaceId) => {
    const scope = await workspaces.resolve(accountId, workspaceId)
    const conversation = await get(accountId, id)
    if ((conversation.workspace_id ?? null) !== scope) throw failure(404, 'Conversation not found in the requested workspace')
    const history = await messages(conversation.id)
    return {
      conversation: transcriptConversation(conversation),
      messages: history.filter(message => ['user', 'assistant'].includes(message.role)).map(transcriptMessage)
    }
  }
  const lookupReference = async (accountId, referenceId, workspaceId) => {
    const decoded = decodeReference(referenceId)
    if (!decoded) throw failure(400, 'A valid Chat reference is required')
    const result = decoded.kind === 'message' ? await pool.query(`
      SELECT message.* FROM chatgpt.messages AS message
      JOIN chatgpt.conversations AS conversation ON conversation.id = message.conversation_id
      WHERE message.id = $1 AND conversation.account_id = $2
        AND NOT message.deleted AND NOT conversation.deleted
        AND message.role IN ('user', 'assistant')
    `, [decoded.id, accountId]) : null
    const message = result?.rows[0]
    if (decoded.kind === 'message' && !message) throw failure(404, 'Message not found')
    const conversation = await get(accountId, message?.conversation_id ?? decoded.id)
    const scope = await workspaces.resolve(accountId, workspaceId === undefined ? conversation.workspace_id : workspaceId)
    if ((conversation.workspace_id ?? null) !== scope) throw failure(404, 'Conversation not found in the requested workspace')
    const content = message
      ? { conversation: transcriptConversation(conversation), messages: [transcriptMessage(message)] }
      : await transcript(accountId, conversation.id, scope)
    return { reference_id: referenceId, kind: decoded.kind, ...content }
  }
  return { get, messages, list, archive, pin, rename, create, fork, detail, exported, transcript, lookupReference }
}
