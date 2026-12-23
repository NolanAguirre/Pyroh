import { failure, route } from '../lib/errors.js'

const storySave = (sessions, stories) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the conversation.')
  response.json(await stories.save(account, request.params.id, request.body))
})

export default storySave
