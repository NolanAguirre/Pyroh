import { failure, route } from '../lib/errors.js'

const reference = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  const workspaceId = request.query.workspace_id
  if (workspaceId !== undefined && typeof workspaceId !== 'string') throw failure(400, 'Use a workspace UUID or null for the default workspace')
  response.json(await store.lookupReference(account.id, request.params.referenceId, workspaceId === 'null' ? null : workspaceId))
})

export default reference
