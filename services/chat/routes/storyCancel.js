import { failure, route } from '../lib/errors.js'

const storyCancel = (sessions, stories) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the conversation.')
  response.json(await stories.cancel(account, request.params.id, request.body))
})

export default storyCancel
