import { route } from '../lib/errors.js'
import { resolveFileWorkspace } from '../lib/workspaces.js'

const fileRead = (sessions, files, workspaces, conversations) => route(async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const account = await sessions.selected(request)
  const { query } = request
  const workspaceId = await resolveFileWorkspace(account.id, query, workspaces, conversations)
  const session = files.createSession(account.id, workspaceId)
  const result = await session.readDocument(query.path, AbortSignal.timeout(30000))
  response.json({ workspace_id: workspaceId, path: result.path, content: result.content, bytes: result.bytes, revision: result.revision })
})

export default fileRead
