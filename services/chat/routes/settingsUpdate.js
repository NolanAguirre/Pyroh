import { failure, route } from '../lib/errors.js'

const settingsUpdate = (sessions, store) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== account.id) throw failure(409, 'The selected account changed. Reload before saving settings.')
  response.json({
    account_id: account.id,
    settings: await store.update(account, {
      default_workspace_id: request.body?.default_workspace_id,
      default_model: request.body?.default_model,
      default_reasoning_effort: request.body?.default_reasoning_effort
    })
  })
})

export default settingsUpdate
