import { failure } from './errors.js'

export const integrations = [
  { provider: 'openrouter', label: 'OpenRouter', resource: config => config.openrouterResource },
  { provider: 'venice', label: 'Venice', resource: config => config.veniceResource },
  { provider: 'hexapi', label: 'HEX', resource: config => config.hexapiResource, apiKeyName: 'HEX_API_KEY', textOnly: true },
  { provider: 'relayllm', label: 'RelayLLM', resource: config => config.relayllmResource, textOnly: true }
]

export const integrationFor = id => typeof id === 'string' && integrations.find(item => id.startsWith(`${item.provider}:`))

const normalize = (row, { provider, label, textOnly }) => {
  const prefix = `${provider}:`
  if (typeof row?.id !== 'string' || !row.id.trim() || row.id.length + prefix.length > 200) return null
  const inputs = row.architecture?.input_modalities
  const outputs = row.architecture?.output_modalities
  if (Array.isArray(inputs) && !inputs.includes('text')) return null
  if (Array.isArray(outputs) && !outputs.includes('text')) return null
  const parameters = Array.isArray(row.supported_parameters) ? row.supported_parameters : []
  const efforts = parameters.includes('reasoning') ? row.reasoning_efforts ?? ['low', 'medium', 'high'] : []
  const reasoning = Array.isArray(efforts) && efforts.length > 0
  const name = typeof row.name === 'string' && row.name.trim() || row.id
  return {
    id: prefix + row.id,
    name: `${label} · ${name}`,
    provider,
    context_window: Number.isSafeInteger(row.context_length) && row.context_length > 0 ? row.context_length : null,
    supports_tools: parameters.includes('tools'),
    supports_reasoning_effort: reasoning,
    reasoning_efforts: reasoning ? efforts : [],
    attachment_kinds: !textOnly && Array.isArray(inputs) && inputs.includes('image') ? ['text', 'image'] : ['text']
  }
}

export const createIntegratedCatalog = (config, integration) => {
  const { label, provider, resource, apiKeyName = `${provider.toUpperCase()}_API_KEY` } = integration
  // Share discovery across simultaneous UI loads and queued turns.
  let catalog = new Map()
  let expires = 0
  let pending
  const load = async () => {
    const response = await fetch(`${resource(config)}/models/integrated`, {
      signal: AbortSignal.timeout(5000),
      redirect: 'error'
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw failure(503, `Check the ${label} service and its ${apiKeyName}, then refresh models.`)
    }
    const body = await response.json()
    if (!Array.isArray(body?.data)) throw failure(502, `${label} returned an invalid model catalog.`)
    const next = new Map()
    for (const row of body.data) {
      const model = normalize(row, integration)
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
      throw failure(503, `The ${label} model catalog is unavailable. Check the ${label} service and refresh models.`)
    }).finally(() => { pending = null })
    return pending
  }
  const modelMetadata = model => {
    const entry = catalog.get(model)
    return entry ? { model, contextWindow: entry.context_window, source: 'catalog' } : null
  }
  return { models, modelMetadata }
}
