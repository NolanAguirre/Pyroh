import { route } from '../lib/errors.js'

const authClaude = (sessions, connections) => route(async (request, response) => {
  const account = await sessions.selected(request)
  response.json((await connections.status(account)).claude)
})

export default authClaude
