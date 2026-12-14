import { failure, route } from '../lib/errors.js'

const attachmentRead = (sessions, conversations, attachments) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.get('X-ChatGPT-Account') !== account.id) throw failure(409, 'The selected account changed. Refresh before downloading files.')
  const conversation = await conversations.get(account.id, request.params.id)
  const history = await conversations.messages(conversation.id)
  const attachment = await attachments.get(account.id, conversation.id, request.params.attachmentId, history)
  const selected = await sessions.selected(request)
  if (selected.id !== account.id) throw failure(409, 'The selected account changed during download. Try again.')
  response.attachment(attachment.filename)
  response.set('Content-Type', 'application/octet-stream')
  response.set('Content-Security-Policy', "sandbox; default-src 'none'")
  response.send(attachment.bytes)
})

export default attachmentRead
