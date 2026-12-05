import { failure, route } from '../lib/errors.js'

const authClaudeDisconnect = (sessions, claude, connections, turns) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (!account.is_owner) throw failure(403, 'Disconnect Claude from the account’s original browser.')
  if (request.body?.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh before disconnecting Claude.')
  await claude.disconnect(account.id, () => turns.cancelProvider(account.id, 'claude'))
  response.json((await connections.status(account)).claude)
})

export default authClaudeDisconnect
