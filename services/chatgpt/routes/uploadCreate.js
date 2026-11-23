import { route } from '../lib/errors.js'

const uploadCreate = (sessions, uploads) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.status(201).json(uploads.createPresignedPutUrl(account.id, request.body?.path))
})

export default uploadCreate
