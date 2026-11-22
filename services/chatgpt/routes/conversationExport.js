import { route } from '../lib/errors.js'

const conversationExport = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  const exported = await store.exported(account.id, request.params.id)
  response.attachment(`chatgpt-${exported.conversation.id}.json`).json(exported)
})

export default conversationExport
