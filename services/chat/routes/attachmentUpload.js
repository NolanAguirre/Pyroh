import express from 'express'
import { failure, route } from '../lib/errors.js'
import { requirePinnedConversation } from '../lib/embedded.js'

const attachmentUpload = (sessions, conversations, attachments) => [
  async (request, response, next) => {
    try {
      const account = await sessions.selected(request)
      if (request.get('X-ChatGPT-Account') !== account.id) throw failure(409, 'The selected account changed. Refresh before attaching files.')
      const ticket = attachments.pending(account.id, request.params.id)
      requirePinnedConversation(request, await conversations.get(account.id, ticket.conversationId))
      request.attachmentAccountId = account.id
      next()
    } catch (error) {
      next(error)
    }
  },
  express.raw({ type: 'application/octet-stream', limit: attachments.limit }),
  route(async (request, response) => {
    const account = await sessions.selected(request)
    if (account.id !== request.attachmentAccountId) throw failure(409, 'The selected account changed during upload. Attach the file again.')
    response.status(201).json({ attachment: await attachments.put(account.id, request.params.id, request.body) })
  })
]

export default attachmentUpload
