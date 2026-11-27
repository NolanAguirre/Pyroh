import { failure, route } from '../lib/errors.js'

const conversations = (sessions, store, usage) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.query.account_id !== undefined && request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before accessing chats.')
  const rows = await store.list(account.id, request.query.archived === 'true', request.query.workspace_id)
  response.json({ conversations: await usage.attachSummaries(account.id, rows) })
})

export default conversations
