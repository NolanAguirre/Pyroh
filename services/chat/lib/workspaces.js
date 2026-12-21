import { randomUUID } from 'node:crypto'
import { failure, requireUuid } from './errors.js'

export const resolveFileWorkspace = async (accountId, query, workspaces, conversations) => {
  if (query.account_id !== accountId) throw failure(409, 'The selected account changed. Refresh the account before accessing files.', 'account_changed')
  if (query.conversation_id === undefined) return workspaces.resolve(accountId, query.workspace_id)

  const conversation = await conversations.get(accountId, query.conversation_id)
  const workspaceId = await workspaces.resolve(accountId, conversation.workspace_id)
  if (query.workspace_id !== undefined && await workspaces.resolve(accountId, query.workspace_id) !== workspaceId) {
    throw failure(409, 'The files workspace does not match the chat', 'workspace_mismatch')
  }
  return workspaceId
}

export const createWorkspaces = pool => {
  const resolve = async (accountId, workspaceId) => {
    if (workspaceId === undefined || workspaceId === null || workspaceId === '') return null
    requireUuid(workspaceId)
    const result = await pool.query('SELECT id FROM chatgpt.workspaces WHERE id = $1 AND account_id = $2 AND NOT deleted', [workspaceId, accountId])
    if (!result.rows[0]) throw failure(404, 'Workspace not found', 'workspace_not_found')
    return result.rows[0].id
  }

  const list = async accountId => {
    const result = await pool.query('SELECT id, name, created_at FROM chatgpt.workspaces WHERE account_id = $1 AND NOT deleted ORDER BY name, id', [accountId])
    return result.rows
  }

  const create = async (accountId, name) => {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw failure(400, 'Enter a workspace name between 1 and 80 characters')
    const trimmed = name.trim()
    if (trimmed.toLowerCase() === '_default') throw failure(400, 'The workspace name _default is reserved')
    try {
      const result = await pool.query('INSERT INTO chatgpt.workspaces (id, account_id, name) VALUES ($1, $2, $3) RETURNING id, name, created_at', [randomUUID(), accountId, trimmed])
      return result.rows[0]
    } catch (error) {
      if (error.code === '23505') throw failure(409, 'A workspace with this name already exists')
      throw error
    }
  }

  return { resolve, list, create }
}
