import { failure } from './errors.js'
import { isOpenRouterModel } from './openrouter.js'

export const isClaudeModel = model => typeof model === 'string' && model.startsWith('claude:')
export const modelProvider = model => {
  if (isOpenRouterModel(model)) return 'openrouter'
  return isClaudeModel(model) ? 'claude' : 'openai'
}

export const createModelCatalog = (openai, claude, openrouter) => {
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
    claude: account => claude.models(account.id),
    openrouter: () => openrouter.models()
  }
  const models = async account => {
    // A missing optional OpenRouter service must not change the signed-out catalog.
    const results = await Promise.allSettled([
      catalogs.openai(account),
      catalogs.claude(account),
      catalogs.openrouter().catch(() => [])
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
    if (effort && model.supports_reasoning_effort !== false && !model.reasoning_efforts.includes(effort)) throw failure(400, 'Choose a reasoning effort supported by this model.')
    return model
  }
  const modelMetadata = (accountId, model) => {
    if (isOpenRouterModel(model)) return openrouter.modelMetadata(model)
    return isClaudeModel(model) ? claude.modelMetadata(accountId, model) : openai.modelMetadata(accountId, model)
  }
  return { models, requireModel, modelMetadata, open: openai.open, consume: openai.consume }
}
