import { failure, route } from '../lib/errors.js'
import { REASONING_EFFORTS } from '../lib/conversations.js'

const conversationCreate = (sessions, store, provider) => route(async (request, response) => {
  const account = await sessions.selected(request)
  if (request.body?.account_id !== undefined && request.body.account_id !== account.id) throw failure(409, 'The selected account changed. Refresh the account before creating a chat.')
  const model = request.body?.model
  if (typeof model !== 'string' || !model || model.length > 200) throw failure(400, 'Choose a model from the ChatGPT model catalog')
  const models = await provider.models(account)
  if (!models.some(value => value.id === model)) throw failure(400, 'This model is not available for the selected ChatGPT account')
  const reasoningEffort = request.body?.reasoning_effort === undefined ? 'medium' : request.body.reasoning_effort
  if (typeof reasoningEffort !== 'string' || !REASONING_EFFORTS.includes(reasoningEffort)) throw failure(400, 'Choose a reasoning effort')
  response.status(201).json({ conversation: await store.create(account.id, model, request.body?.workspace_id, reasoningEffort) })
})

export default conversationCreate
