import { failure, route } from '../lib/errors.js'

const uploadCreate = (sessions, uploads, workspaces, conversations) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== undefined && request.body.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before uploading files.')
  const workspaceId = request.body?.conversation_id === undefined
    ? await workspaces.resolve(account.id, request.body?.workspace_id)
    : (await conversations.get(account.id, request.body.conversation_id)).workspace_id
  if (request.body?.conversation_id !== undefined && request.body?.workspace_id !== undefined) {
    const requested = await workspaces.resolve(account.id, request.body.workspace_id)
    if (requested !== workspaceId) throw failure(409, 'The upload workspace does not match the chat')
  }
  response.status(201).json(uploads.createPresignedPutUrl(account.id, workspaceId, request.body?.path))
})

export default uploadCreate
