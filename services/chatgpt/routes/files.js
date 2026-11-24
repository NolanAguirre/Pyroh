import { failure, route } from '../lib/errors.js'

const files = (sessions, workspace) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before accessing files.')
  const result = await workspace.createSession(account.id).execute('list_files', { path: request.query.path ?? '' }, AbortSignal.timeout(30000))
  if (!result.ok) throw failure(400, result.error, 'file_error')
  response.json({
    path: result.path,
    truncated: result.truncated,
    entries: result.entries.map(entry => ({
      name: entry.path.split('/').at(-1),
      path: entry.path,
      type: entry.type === 'directory' ? 'dir' : 'file',
      size: entry.bytes,
      mtime: entry.mtime
    }))
  })
})

export default files
