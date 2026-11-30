import { failure, route } from '../lib/errors.js'

const messageCreate = (sessions, turns) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== undefined && request.body.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh before sending.')
  response.status(202).json(await turns.send(account, request.params.id, request.body?.content, request.body?.files_enabled, request.body?.model, request.body?.reasoning_effort, request.body?.attachment_ids))
})

export default messageCreate
