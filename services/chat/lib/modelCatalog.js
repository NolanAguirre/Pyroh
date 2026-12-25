import { failure } from './errors.js'
import { createIntegratedCatalog, integrationFor, integrations } from './integratedModels.js'

export const isClaudeModel = model => typeof model === 'string' && model.startsWith('claude:')
export const modelProvider = model => {
  if (isClaudeModel(model)) return 'claude'
  return integrationFor(model)?.provider ?? 'openai'
}

export const defaultEffort = model => modelProvider(model) === 'venice' ? 'high' : 'medium'
export const isVeniceEffort = effort => effort === 'none' || effort === 'max'

export const conversationEffort = (model, conversation) => {
  if (model !== conversation.model && (modelProvider(model) === 'venice' || isVeniceEffort(conversation.reasoning_effort))) return defaultEffort(model)
  return conversation.reasoning_effort ?? defaultEffort(model)
}

export const createModelCatalog = (openai, claude, config) => {
  const integrated = new Map(integrations.map(item => [item.provider, createIntegratedCatalog(config, item)]))
  const catalogs = {
    openai: async account => {
      if (!account.plan_enabled) return []
      const rows = await openai.models(account)
      return rows.filter(model => modelProvider(model.id) === 'openai').map(model => ({
        ...model,
        provider: 'openai',
        reasoning_efforts: model.reasoning_efforts ?? ['low', 'medium', 'high', 'xhigh'],
        attachment_kinds: model.attachment_kinds ?? ['text', 'image', 'file']
      }))
    },
    claude: account => claude.models(account.id)
  }
  for (const [name, catalog] of integrated) catalogs[name] = catalog.models
  const models = async account => {
    // Optional service outages should not hide other providers or change the signed-out catalog.
    const results = await Promise.allSettled([
      catalogs.openai(account),
      catalogs.claude(account),
      ...Array.from(integrated.values(), catalog => catalog.models().catch(() => []))
    ])
    const catalog = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
    if (!catalog.length) {
      const failed = results.find(result => result.status === 'rejected')
      if (failed) throw failed.reason
    }
    return catalog
  }
  const requireModel = async (account, id, effort) => {
    const available = await catalogs[modelProvider(id)](account)
    const model = available.find(model => model.id === id)
    if (!model) throw failure(400, 'This model is unavailable. Check its connection in Settings and refresh the models.')
    const unsupportedVeniceEffort = isVeniceEffort(effort) && (model.provider !== 'venice' || model.supports_reasoning_effort === false)
    const unsupportedEffort = effort && model.supports_reasoning_effort !== false && !model.reasoning_efforts.includes(effort)
    if (unsupportedVeniceEffort || unsupportedEffort) throw failure(400, 'Choose a reasoning effort supported by this model.')
    return model
  }
  const modelMetadata = (accountId, model) => {
    const catalog = integrated.get(modelProvider(model))
    if (catalog) return catalog.modelMetadata(model)
    return isClaudeModel(model) ? claude.modelMetadata(accountId, model) : openai.modelMetadata(accountId, model)
  }
  return { models, requireModel, modelMetadata, open: openai.open, consume: openai.consume }
}
