import { failure, route } from '../lib/errors.js'

const conversationArchive = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  const archived = request.body?.archived ?? true
  if (typeof archived !== 'boolean') throw failure(400, 'archived must be true or false')
  response.json({ conversation: await store.archive(account.id, request.params.id, archived) })
})

export default conversationArchive
