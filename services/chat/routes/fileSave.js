import { failure, route } from '../lib/errors.js'

const fileSave = (sessions, files, workspaces, conversations) => route(async (request, response) => {
  const account = await sessions.selected(request)
  const body = request.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure(400, 'Send a file save object', 'file_error')
  if (body.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before accessing files.')
  const workspaceId = body.conversation_id === undefined
    ? await workspaces.resolve(account.id, body.workspace_id)
    : (await conversations.get(account.id, body.conversation_id)).workspace_id
  if (body.conversation_id !== undefined && body.workspace_id !== undefined) {
    const requested = await workspaces.resolve(account.id, body.workspace_id)
    if (requested !== workspaceId) throw failure(409, 'The files workspace does not match the chat')
  }
  const result = await files.save(account.id, workspaceId, body.path, body.content, body.revision, AbortSignal.timeout(30000))
  response.set('Cache-Control', 'no-store').json({ workspace_id: workspaceId, ...result })
})

export default fileSave
