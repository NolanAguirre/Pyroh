import { failure, route } from '../lib/errors.js'

const settings = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.query.account_id !== account.id) throw failure(409, 'The selected account changed. Reload before accessing settings.')
  response.json({ account_id: account.id, settings: await store.read(account.id) })
})

export default settings
