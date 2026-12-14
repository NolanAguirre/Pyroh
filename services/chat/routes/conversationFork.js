import { failure, route } from '../lib/errors.js'

const conversationFork = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== undefined && request.body.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before forking a chat.')
  response.status(201).json({ conversation: await store.fork(account.id, request.params.id, request.body?.mode) })
})

export default conversationFork
