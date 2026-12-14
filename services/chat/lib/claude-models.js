import { randomUUID } from 'node:crypto'
import { claudeError, runClaudeProcess } from './claude-process.js'

const tiers = ['opus', 'sonnet', 'haiku']
const efforts = ['low', 'medium', 'high', 'xhigh']
const fullModelId = value => typeof value === 'string' && value.length <= 180 && /^claude-[a-z0-9][a-z0-9.-]*(?:\[1m\])?$/.test(value) && /\d/.test(value)
const discoveryError = () => claudeError('Unable to discover versioned Claude models. Refresh the connection or update the native Claude CLI.', 'claude_models_unavailable', 503)

const normalizeModels = rows => {
  if (!Array.isArray(rows) || rows.length > 256) throw discoveryError()
  const versions = new Map()
  const aliases = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.disabled) continue
    const id = fullModelId(row.value) ? row.value : fullModelId(row.resolvedModel) ? row.resolvedModel : null
    if (!id) continue
    const name = typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.trim().slice(0, 200) : id
    const supportedEfforts = row.supportsEffort === false ? [] : Array.isArray(row.supportedEffortLevels)
      ? efforts.filter(effort => row.supportedEffortLevels.includes(effort))
      : row.supportsEffort === true ? ['low', 'medium', 'high'] : []
    const model = {
      id: `claude:${id}`,
      name: `${name} (${id})`,
      provider: 'claude',
      context_window: null,
      reasoning_efforts: supportedEfforts,
      supports_reasoning_effort: row.supportsEffort === true || supportedEfforts.length > 0,
      attachment_kinds: ['text']
    }
    // Prefer an explicit picker row's name and capabilities over an alias row.
    if (!versions.has(id) || row.value === id) versions.set(id, model)
    if (tiers.includes(row.value)) aliases.set(row.value, {
      ...model,
      id: `claude:${row.value}`,
      name: `Claude ${row.value[0].toUpperCase()}${row.value.slice(1)} (automatic: ${id})`
    })
  }
  // Keep the active legacy model selectable when the CLI picker omits it.
  if (!versions.has('claude-opus-5')) versions.set('claude-opus-5', {
    id: 'claude:claude-opus-5',
    name: 'Claude Opus 5 (claude-opus-5)',
    provider: 'claude',
    context_window: null,
    reasoning_efforts: [],
    supports_reasoning_effort: false,
    attachment_kinds: ['text']
  })
  return [...versions.values(), ...aliases.values()]
}

const discoverModels = async (account, signal) => {
  const requestId = randomUUID()
  let models
  await runClaudeProcess({
    ...account,
    args: [
      ...account.baseArgs,
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
      '--no-session-persistence', '--disable-slash-commands', '--no-chrome'
    ],
    // Initialize only: no user prompt, inference, or tool execution.
    input: `${JSON.stringify({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize' } })}\n`,
    keepInputOpen: true,
    timeout: 15000,
    outputLimit: 1048576,
    signal,
    onMessage: event => {
      if (event.type === 'control_request' || event.type === 'result') throw discoveryError()
      if (event.type !== 'control_response' || event.response?.request_id !== requestId) return
      if (event.response.subtype !== 'success') throw discoveryError()
      models = normalizeModels(event.response.response?.models)
      return true
    }
  })
  if (!models) throw discoveryError()
  return models
}

export const createClaudeModels = () => {
  const cache = new Map()
  const clear = accountId => {
    cache.get(accountId)?.controller.abort()
    cache.delete(accountId)
  }
  const models = async (accountId, account) => {
    const key = `${account.command}:${account.configDirectory}`
    const existing = cache.get(accountId)
    if (existing?.key === key && (existing.pending || existing.expires > Date.now())) {
      return structuredClone(await existing.promise)
    }
    clear(accountId)
    if (cache.size >= 128) {
      const oldest = [...cache].find(([, entry]) => !entry.pending)
      if (!oldest) throw discoveryError()
      clear(oldest[0])
    }
    const entry = { key, controller: new AbortController(), pending: true, expires: 0, models: null }
    cache.set(accountId, entry)
    entry.promise = discoverModels(account, entry.controller.signal).then(result => {
      entry.models = result
      entry.expires = Date.now() + 300000
      return result
    }).catch(error => {
      if (entry.controller.signal.aborted || error?.code === 'aborted') throw error
      entry.models = normalizeModels([])
      entry.expires = Date.now() + 15000
      return entry.models
    }).finally(() => {
      entry.pending = false
    })
    return structuredClone(await entry.promise)
  }
  const modelMetadata = (accountId, model) => {
    const entry = cache.get(accountId)
    return entry?.expires > Date.now() && entry.models?.some(item => item.id === model)
      ? { model, contextWindow: null, source: 'claude_cli' }
      : null
  }
  return { models, modelMetadata, clear }
}
