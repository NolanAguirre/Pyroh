import { route } from '../lib/errors.js'

const models = (sessions, provider) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.json({ models: await provider.models(account) })
})

export default models
