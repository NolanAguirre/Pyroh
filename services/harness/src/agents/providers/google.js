const config = require('../../config')
const { createAcpClient } = require('../acp/client')
const { createAcpDriver } = require('../acp/driver')

// Antigravity reports account-specific model choices on the session, not initialize.
const modelState = (session) => {
  const option = session.configOptions?.find(entry => entry.id === 'model')
  const current = option?.currentValue || session.models?.currentModelId
  const choices = option?.options?.flatMap(entry => entry.options || [entry]) || []
  const available = choices.length ? choices : session.models?.availableModels || []
  const models = available.map(entry => {
    const id = entry.value || entry.modelId
    return { id, displayName: entry.name || id, isDefault: id === current }
  }).filter(entry => entry.id)
  return { current, models: models.sort((a, b) => Number(b.isDefault) - Number(a.isDefault)) }
}

const listModels = async (client) => {
  const session = await client.newSession({ cwd: process.cwd() })
  const { models } = modelState(session)
  if (!models.length) throw new Error('Google returned no available models')
  return models
}

const openSession = async (client, id, settings, mcpServers) => {
  const params = { cwd: settings.cwd, mcpServers }
  const session = id ? await client.resumeSession(id, params) : await client.newSession(params)
  const sessionId = id || session.sessionId
  if (!sessionId || (id && session.sessionId && session.sessionId !== id)) {
    throw new Error('Google returned an unexpected conversation ID')
  }
  const { current } = modelState(session)
  const selectedModel = settings.model || current
  if (selectedModel && selectedModel !== current) {
    const updated = await client.setConfigOption(sessionId, 'model', selectedModel)
    const resolved = modelState(updated || {}).current
    if (resolved && resolved !== selectedModel) throw new Error(`Google model unavailable: ${selectedModel}`)
  }
  return { sessionId, selectedModel }
}

const createDriver = ({ tools = {}, bin = config.googleBin } = {}) => {
  const servers = tools.mcpServers || []
  const isHarnessMcpCall = (call) => {
    if (call.kind && call.kind !== 'other') return false
    const name = call.rawInput?.name || call.title?.replace(/^Run /, '')
    if (typeof name !== 'string' || !/^[\w.-]+$/.test(name)) return false
    return servers.some(server => name.startsWith(`mcp_${server.name}_`) ||
      name.startsWith(`mcp__${server.name}__`) ||
      (name === 'call_mcp_tool' && call.rawInput?.server_name === server.name))
  }
  return createAcpDriver({
    provider: 'google', label: 'Google', tools, listModels, openSession, isHarnessMcpCall,
    createClient: ({ cwd, onPermission, onFailure }) => createAcpClient({
      bin, cwd, args: ['acp'], onPermission, onFailure,
      label: 'Google', loginCommand: 'agy login',
      installHint: 'Install the Antigravity CLI or set HARNESS_GOOGLE_BIN to its agy executable.',
    }),
  })
}

module.exports = { createDriver }
