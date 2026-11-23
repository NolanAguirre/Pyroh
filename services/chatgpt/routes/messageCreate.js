import { route } from '../lib/errors.js'

const messageCreate = (sessions, turns) => route(async (request, response) => {
  const account = await sessions.selected(request)
  await turns.send(request, response, account, request.params.id, request.body?.content, request.body?.files_enabled)
})

export default messageCreate
