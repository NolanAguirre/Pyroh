import { failure } from './errors.js'

const prefix = 'openrouter:'
export const isOpenRouterModel = id => typeof id === 'string' && id.startsWith(prefix)
export const openRouterModelId = id => id.slice(prefix.length)

const normalize = row => {
  if (typeof row?.id !== 'string' || !row.id.trim() || row.id.length + prefix.length > 200) return null
  const inputs = row.architecture?.input_modalities
  const outputs = row.architecture?.output_modalities
  if (Array.isArray(inputs) && !inputs.includes('text')) return null
  if (Array.isArray(outputs) && !outputs.includes('text')) return null
  const parameters = Array.isArray(row.supported_parameters) ? row.supported_parameters : []
  const reasoning = parameters.includes('reasoning')
  const name = typeof row.name === 'string' && row.name.trim() || row.id
  return {
    id: prefix + row.id,
    name: `OpenRouter · ${name}`,
    provider: 'openrouter',
    context_window: Number.isSafeInteger(row.context_length) && row.context_length > 0 ? row.context_length : null,
    supports_tools: parameters.includes('tools'),
    supports_reasoning_effort: reasoning,
    reasoning_efforts: reasoning ? ['low', 'medium', 'high'] : [],
    attachment_kinds: Array.isArray(inputs) && inputs.includes('image') ? ['text', 'image'] : ['text']
  }
}

export const createOpenRouter = config => {
  // The service has one catalog. Share discovery across simultaneous UI loads and queued turns.
  let catalog = new Map()
  let expires = 0
  let pending
  const load = async () => {
    const response = await fetch(`${config.openrouterResource}/models`, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error'
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw failure(503, 'Check the OpenRouter service and its OPENROUTER_API_KEY, then refresh models.')
    }
    const body = await response.json()
    if (!Array.isArray(body?.data)) throw failure(502, 'OpenRouter returned an invalid model catalog.')
    const next = new Map()
    for (const row of body.data) {
      const model = normalize(row)
      if (model) next.set(model.id, model)
    }
    catalog = next
    expires = Date.now() + 60000
    return [...catalog.values()]
  }
  const models = async () => {
    if (expires > Date.now()) return [...catalog.values()]
    pending ??= load().catch(error => {
      if (error.safe) throw error
      throw failure(503, 'The OpenRouter model catalog is unavailable. Check the OpenRouter service and refresh models.')
    }).finally(() => { pending = null })
    return pending
  }
  const modelMetadata = model => {
    const entry = catalog.get(model)
    return entry ? { model, contextWindow: entry.context_window, source: 'catalog' } : null
  }
  return { models, modelMetadata }
}
