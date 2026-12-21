import { route } from '../lib/errors.js'
import { resolveFileWorkspace } from '../lib/workspaces.js'

const files = (sessions, files, workspaces, conversations) => route(async (request, response) => {
  response.set('Cache-Control', 'no-store')
  const account = await sessions.selected(request)
  const { query } = request
  const workspaceId = await resolveFileWorkspace(account.id, query, workspaces, conversations)
  const session = files.createSession(account.id, workspaceId)
  const result = await session.listDirectory(query.path ?? '', query.cursor, AbortSignal.timeout(30000))
  response.json({
    workspace_id: workspaceId,
    path: result.path,
    truncated: result.truncated,
    next: result.next,
    entries: result.entries.map(entry => ({
      name: entry.path.split('/').at(-1),
      path: entry.path,
      absolute: query.relative_only === 'true' ? undefined : entry.absolute,
      type: entry.type === 'directory' ? 'dir' : 'file',
      size: entry.bytes,
      mtime: entry.mtime
    }))
  })
})

export default files
