const config = require('../../config')
const { createGrokClient } = require('../grok')
const { normalizeGrokOptions } = require('./grokOptions')
const { createAcpDriver } = require('../acp/driver')

const HARNESS_MCP_TOOLS = ['create_memory', 'terminal_prepare']

const listModels = async (client) => {
  const { currentModelId, availableModels } = await client.models()
  return availableModels.map((m) => {
    const efforts = m._meta?.reasoningEfforts || []
    return {
      id: m.modelId,
      displayName: m.name,
      isDefault: m.modelId === currentModelId,
      defaultReasoningEffort: efforts.find((effort) => effort.default)?.value || null,
      supportedReasoningEfforts: efforts.map((effort) => ({ reasoningEffort: effort.value, description: effort.description })),
    }
  }).sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
}


const createDriver = ({ tools = {}, grok = {}, bin = config.grokBin } = {}) => {
  const options = normalizeGrokOptions(grok)
  const harnessMcp = Array.isArray(tools.mcpServers) ? tools.mcpServers : []
  // ACP permission requests do not name the MCP server reliably, so match the
  // server name or a harness MCP tool name anywhere in the request.
  const isHarnessMcpCall = (call) => {
    if (!harnessMcp.length) return false
    const name = call.rawInput?.name
    if (harnessMcp.some(server => server.name === 'harness_agents') &&
      ['workspace_list', 'image_list', 'spawn', 'status', 'wait', 'stop', 'terminal_prepare'].some(tool => name === `mcp__harness_agents__${tool}` || name === `harness_agents/${tool}`)) return true
    const text = JSON.stringify([call.title, call.kind, name, call._meta])
    if (text.includes('delete_memory') && harnessMcp.some(server => server.name === 'harness_memory' && server.url.includes('/mcp/direct/'))) return true
    return [...harnessMcp.map((server) => server.name), ...HARNESS_MCP_TOOLS].some((name) => text.includes(name))
  }

  const openSession = async (client, id, settings, mcpServers) => {
    const models = await listModels(client)
    const model = settings.model || models.find((m) => m.isDefault)?.id || models[0]?.id
    if (!model) throw new Error('No Grok models available')
    const entry = models.find((m) => m.id === model)
    if (!entry) throw new Error(`Grok model unavailable: ${model}`)
    if (options.reasoningEffort && !entry.supportedReasoningEfforts.some((e) => e.reasoningEffort === options.reasoningEffort)) {
      throw new Error(`${model} does not support reasoning effort ${options.reasoningEffort}`)
    }
    const response = id
      ? await client.resumeSession(id, { cwd: settings.cwd, mcpServers })
      : await client.newSession({ cwd: settings.cwd, mcpServers })
    const sessionId = id || response.sessionId
    // Resumed sessions keep their stored model and effort; spawn flags only seed new sessions.
    if (settings.model && response?.models?.currentModelId !== settings.model) {
      await client.setConfigOption(sessionId, 'model', settings.model)
    }
    const selectedModel = settings.model || response?.models?.currentModelId || model
    if (id && options.reasoningEffort) await client.setConfigOption(sessionId, 'reasoning_effort', options.reasoningEffort)
    return { sessionId, selectedModel }
  }

  return createAcpDriver({
    provider: 'grok', label: 'Grok', tools, isHarnessMcpCall, listModels, openSession,
    createClient: ({ model, onPermission, onFailure }) => createGrokClient({
      bin, model, reasoningEffort: options.reasoningEffort, onPermission, onFailure,
    }),
  })
}

module.exports = { createDriver }
