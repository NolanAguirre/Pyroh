import { failure, route } from '../lib/errors.js'

const authClaudeDisconnect = (sessions, claude, connections, turns, stories) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh before disconnecting Claude.')
  await claude.disconnect(account.id, () => {
    stories.cancelProvider(account.id, 'claude')
    return turns.cancelProvider(account.id, 'claude')
  })
  response.json((await connections.status(account)).claude)
})

export default authClaudeDisconnect
