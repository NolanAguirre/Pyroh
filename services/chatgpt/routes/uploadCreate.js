import { failure, route } from '../lib/errors.js'

const uploadCreate = (sessions, uploads) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== undefined && request.body.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before uploading files.')
  response.status(201).json(uploads.createPresignedPutUrl(account.id, request.body?.path))
})

export default uploadCreate
