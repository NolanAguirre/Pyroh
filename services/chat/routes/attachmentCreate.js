import { failure, route } from '../lib/errors.js'

const attachmentCreate = (sessions, conversations, attachments) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh before attaching files.')
  await conversations.get(account.id, request.params.id)
  response.status(201).json(attachments.create(account.id, request.params.id, request.body?.filename, request.body?.size))
})

export default attachmentCreate
