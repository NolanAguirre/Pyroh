import { failure, route } from '../lib/errors.js'

const workspaceCreate = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== undefined && request.body.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before creating a workspace.')
  response.status(201).json({ workspace: await store.create(account.id, request.body?.name) })
})

export default workspaceCreate
