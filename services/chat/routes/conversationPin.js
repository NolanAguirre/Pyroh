import { failure, route } from '../lib/errors.js'

const conversationPin = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  const pinned = request.body?.pinned ?? true
  if (typeof pinned !== 'boolean') throw failure(400, 'pinned must be true or false')
  response.json({ conversation: await store.pin(account.id, request.params.id, pinned) })
})

export default conversationPin
