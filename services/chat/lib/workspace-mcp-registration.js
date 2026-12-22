import { failure, requireUuid } from './errors.js'
import { isWorkspaceMcpProvider } from './workspace-mcp.js'

export const workspaceMcpRegistration = async (request, oauth) => {
  if (request.get('sec-fetch-site') || request.get('sec-fetch-dest')) throw failure(403, 'Server registration required')
  const { provider, id } = request.params
  if (!isWorkspaceMcpProvider(provider)) throw failure(404, 'Unknown workspace MCP provider')
  const body = request.body
  const fields = request.method === 'PUT' ? ['account_id', 'link_id', 'token'] : ['account_id', 'link_id']
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(request.query).length ||
      Object.keys(body).some(key => !fields.includes(key))) {
    throw failure(400, 'Invalid workspace MCP registration')
  }
  const accountId = requireUuid(body.account_id).toLowerCase()
  const workspaceId = requireUuid(id)
  const linkId = requireUuid(body.link_id)
  const session = request.localSession
  if (accountId !== session.active_account_id) throw failure(409, 'The selected account changed', 'account_changed')
  await oauth.requireAuthenticated(session)
  return { accountId, workspaceId, sessionId: session.id, provider, linkId }
}
