import { failure } from './errors.js'

export const isClaudeModel = model => typeof model === 'string' && model.startsWith('claude:')

export const createModelCatalog = (openai, claude) => {
  const models = async account => {
    const results = await Promise.allSettled([
      account.plan_enabled ? openai.models(account) : Promise.resolve([]),
      claude.models(account.id)
    ])
    const catalog = results.flatMap((result, index) => result.status === 'fulfilled' ? result.value.map(model => ({
      ...model,
      provider: index ? 'claude' : 'openai',
      reasoning_efforts: model.reasoning_efforts ?? (index ? ['low', 'medium', 'high'] : ['low', 'medium', 'high', 'xhigh']),
      attachment_kinds: model.attachment_kinds ?? ['text', 'image', 'file']
    })) : [])
    if (!catalog.length) {
      const failed = results.find(result => result.status === 'rejected')
      if (failed) throw failed.reason
    }
    return catalog
  }
  const requireModel = async (account, id, effort) => {
    const available = isClaudeModel(id) ? await claude.models(account.id) : await models(account)
    const model = available.find(model => model.id === id)
    if (!model) throw failure(400, 'This model is unavailable. Check its connection in Settings and refresh the models.')
    if (effort && model.supports_reasoning_effort !== false && !model.reasoning_efforts.includes(effort)) throw failure(400, 'Choose a reasoning effort supported by this model.')
    return model
  }
  const modelMetadata = (accountId, model) => isClaudeModel(model) ? claude.modelMetadata(accountId, model) : openai.modelMetadata(accountId, model)
  return { models, requireModel, modelMetadata, open: openai.open, consume: openai.consume }
}
