import { failure, route } from '../lib/errors.js'

const settings = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Reload before accessing settings.')
  if (request.query.workspace_id !== undefined) {
    response.json({ account_id: account.id, ...await store.readWorkspace(account.id, request.query.workspace_id) })
    return
  }
  response.json({ account_id: account.id, settings: await store.read(account.id) })
})

export default settings
