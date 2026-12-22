import { failure, requireUuid } from './errors.js'

const mismatch = () => failure(409, 'This request does not match the embedded workspace', 'workspace_mismatch')

export const embeddedScope = workspaces => async (request, response, next) => {
  const { embedded, account_id: accountId, workspace_id: workspaceId } = request.query
  if (embedded === undefined) return next()
  if (embedded !== '1' || !accountId || !workspaceId) throw mismatch()
  if (accountId !== request.localSession.active_account_id) {
    throw failure(409, 'The selected account changed', 'account_changed')
  }
  request.localSession.pinnedAccountId = accountId
  request.pinnedWorkspaceId = await workspaces.resolve(accountId, requireUuid(workspaceId))
  if (!request.pinnedWorkspaceId || request.pinnedWorkspaceId !== workspaceId) throw mismatch()

  const path = request.path.toLowerCase().replace(/\/+$/, '')
  if (request.method === 'POST' || path === '/files/save') {
    if (request.body?.account_id !== accountId || request.body?.workspace_id !== workspaceId) throw mismatch()
    if (path.startsWith('/auth/') || ['/settings', '/workspaces', '/mcp'].includes(path)) throw mismatch()
  }
  next()
}

export const requirePinnedConversation = (request, conversation) => {
  if (request.pinnedWorkspaceId && conversation.workspace_id !== request.pinnedWorkspaceId) throw mismatch()
}

export const embeddedConversation = store => async (request, response, next) => {
  if (request.pinnedWorkspaceId) {
    const conversation = await store.get(request.localSession.pinnedAccountId, request.params.id)
    requirePinnedConversation(request, conversation)
  }
  next()
}
