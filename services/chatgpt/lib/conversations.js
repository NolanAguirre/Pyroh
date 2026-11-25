import { randomUUID } from 'node:crypto'
import { failure, requireUuid } from './errors.js'

export const publicConversation = row => ({ id: row.id, workspace_id: row.workspace_id ?? null, title: row.title, model: row.model, archived: Boolean(row.archived), pinned: Boolean(row.pinned), created_at: row.created_at, updated_at: row.updated_at })
export const publicMessage = row => ({
  id: row.id,
  role: row.role,
  content: row.content,
  status: row.status,
  created_at: row.created_at,
  tool_activity: (row.provider_response?.tool_activity || []).map(item => item.status === 'running' && row.status !== 'streaming'
    ? { ...item, status: 'interrupted', result: { ok: false, error: 'The operation was interrupted. Read the file before retrying a write.' } }
    : item),
  ...(row.error ? { error: row.error } : {})
})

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
  const create = async (accountId, model, workspaceId = null) => {
    const scope = await workspaces.resolve(accountId, workspaceId)
    const result = await pool.query('INSERT INTO chatgpt.conversations (id, account_id, workspace_id, model) VALUES ($1, $2, $3, $4) RETURNING *', [randomUUID(), accountId, scope, model])
    return publicConversation(result.rows[0])
  }
  const detail = async (accountId, id) => {
    const conversation = await get(accountId, id)
    return { conversation: publicConversation(conversation), messages: (await messages(id)).map(publicMessage) }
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
  return { get, messages, list, archive, pin, create, detail, exported }
}
