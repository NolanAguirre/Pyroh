import { failure, route } from '../lib/errors.js'

const conversations = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.query.account_id !== undefined && request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before accessing chats.')
  response.json({ conversations: await store.list(account.id, request.query.archived === 'true', request.query.workspace_id) })
})

export default conversations
