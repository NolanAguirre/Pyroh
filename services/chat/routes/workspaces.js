import { failure, route } from '../lib/errors.js'

const workspaces = (sessions, store) => route(async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const account = await sessions.selected(request)
  if (request.query.account_id !== undefined && request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before accessing workspaces.', 'account_changed')
  const workspaces = await store.list(account.id)
  response.json({ workspaces: request.pinnedWorkspaceId ? workspaces.filter(item => item.id === request.pinnedWorkspaceId) : workspaces })
})

export default workspaces
