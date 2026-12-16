import { failure, route } from '../lib/errors.js'

const files = (sessions, files, workspaces, conversations) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before accessing files.')
  const workspaceId = request.query.conversation_id === undefined
    ? await workspaces.resolve(account.id, request.query.workspace_id)
    : (await conversations.get(account.id, request.query.conversation_id)).workspace_id
  if (request.query.conversation_id !== undefined && request.query.workspace_id !== undefined) {
    const requested = await workspaces.resolve(account.id, request.query.workspace_id)
    if (requested !== workspaceId) throw failure(409, 'The files workspace does not match the chat')
  }
  const batch = await files.createSession(account.id, workspaceId).execute('list_files', { items: [{ path: request.query.path ?? '' }] }, AbortSignal.timeout(30000))
  const result = batch.results?.[0] ?? batch
  if (!result.ok) throw failure(400, result.error, 'file_error')
  response.json({
    workspace_id: workspaceId,
    path: result.path,
    truncated: result.truncated,
    entries: result.entries.map(entry => ({
      name: entry.path.split('/').at(-1),
      path: entry.path,
      absolute: entry.absolute,
      type: entry.type === 'directory' ? 'dir' : 'file',
      size: entry.bytes,
      mtime: entry.mtime
    }))
  })
})

export default files
