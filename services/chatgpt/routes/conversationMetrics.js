import { failure, route } from '../lib/errors.js'

const conversationMetrics = (sessions, usage) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.query.account_id !== undefined && request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before accessing chats.')
  response.set('Cache-Control', 'no-store').json({ metrics: await usage.detail(account.id, request.params.id) })
})

export default conversationMetrics
