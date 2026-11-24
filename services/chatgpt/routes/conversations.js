import { route } from '../lib/errors.js'

const conversations = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.json({ conversations: await store.list(account.id, request.query.archived === 'true') })
})

export default conversations
