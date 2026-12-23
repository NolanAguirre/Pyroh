import { failure, route } from '../lib/errors.js'

const storyContinue = (sessions, stories) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the conversation.')
  response.status(202).json(await stories.start(account, request.params.id, request.body))
})

export default storyContinue
