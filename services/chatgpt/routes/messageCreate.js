import { route } from '../lib/errors.js'

const messageCreate = (sessions, turns) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.status(202).json(await turns.send(account, request.params.id, request.body?.content, request.body?.files_enabled, request.body?.model, request.body?.reasoning_effort))
})

export default messageCreate
