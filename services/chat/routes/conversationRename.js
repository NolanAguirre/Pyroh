import { route } from '../lib/errors.js'

const conversationRename = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.json({ conversation: await store.rename(account.id, request.params.id, request.body?.title) })
})

export default conversationRename
