import { route } from '../lib/errors.js'

const conversation = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.json(await store.detail(account.id, request.params.id))
})

export default conversation
