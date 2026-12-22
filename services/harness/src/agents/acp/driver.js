const crypto = require('crypto')
const { composePromptWithProvenance } = require('../modes')
const { capture } = require('../../prompt/provenance')
const { imageMetadata } = require('../images')
const { providerMode } = require('../providerModes')

const CANCELLED = { outcome: { outcome: 'cancelled' } }

// Grok's input count includes cached tokens and its output count includes reasoning.
const normalizeUsage = (usage) => usage ? {
  inputTokens: usage.inputTokens || 0,
  outputTokens: usage.outputTokens || 0,
  cacheReadTokens: usage.cachedReadTokens || 0,
  cacheWriteTokens: usage.cacheCreationTokens || 0,
  reasoningTokens: usage.reasoningTokens || 0,
  totalTokens: usage.totalTokens ?? ((usage.inputTokens || 0) + (usage.outputTokens || 0)),
} : null

const stopStatus = (reason) => reason === 'end_turn' ? 'completed' : reason === 'cancelled' ? 'cancelled' : 'error'

const toolOutput = (update) => {
  const content = Array.isArray(update.content) ? update.content : []
  const text = content
    .filter((item) => item.type === 'content' && item.content?.type === 'text')
    .map((item) => item.content.text)
    .join('\n')
  if (text) return text
  return update.rawOutput ?? (content.length ? content : undefined)
}

const createAcpDriver = ({ provider, label, tools, createClient, isHarnessMcpCall, listModels, openSession }) => {
  const harnessMcp = Array.isArray(tools.mcpServers) ? tools.mcpServers : []
  const mcpServers = harnessMcp.map((server) => ({ type: 'http', name: server.name, url: server.url, headers: [] }))
  let client = null
  let sessionId = null
  let currentMode = null
  let selectedModel = null
  let active = null

  const emit = (event) => active?.emit({ ...event, runId: active.id })

  const finish = (status, error = null) => {
    if (!active || active.done) return
    active.done = true
    clearTimeout(active.cancelTimer)
    const result = {
      status,
      result: active.messages.filter(Boolean).join('\n\n'),
      usage: active.usage,
      durationMs: Date.now() - active.startedAt,
      error,
    }
    emit({ type: 'result', ...result })
    active.resolve(result)
  }

  const onPermission = async (params, signal) => {
    if (!active || active.done || params.sessionId !== sessionId) return CANCELLED
    const choices = params.options || []
    const selected = (choice) => ({ outcome: { outcome: 'selected', optionId: choice.optionId } })
    if (tools.disableDelegation) {
      const call = params.toolCall
      const delegationTool = /^(?:run )?(?:task|agent|sub[ _-]?agent|delegate|spawn|launch[ _-]?agent|invoke[ _-]?agent)(?:\b|_)/i
      if ([call?.kind, call?.title, call?.rawInput?.name].some(name => delegationTool.test(name))) return CANCELLED
    }
    if (isHarnessMcpCall(params.toolCall || {})) {
      const allow = choices.find((choice) => choice.kind === 'allow_once') ||
        choices.find((choice) => String(choice.kind || '').startsWith('allow'))
      if (allow) return selected(allow)
    }
    if (providerMode(provider, active.mode).tools.approvals === 'deny' || typeof tools.askUser !== 'function') {
      const reject = choices.find((choice) => String(choice.kind || '').startsWith('reject'))
      return reject ? selected(reject) : CANCELLED
    }
    const call = params.toolCall || {}
    const value = await tools.askUser({
      id: `q_${crypto.randomBytes(12).toString('hex')}`,
      kind: 'approval',
      allowFreeText: false,
      question: call.title || 'Approve this operation?',
      details: { kind: call.kind, input: call.rawInput, locations: call.locations },
      options: choices.map((choice) => choice.name),
    }, { signal })
    const choice = choices.find((entry) => entry.name === value)
    if (!choice) throw new Error('Invalid approval decision')
    return selected(choice)
  }

  const onUpdate = (update) => {
    if (!active || active.done) return
    const kind = update.sessionUpdate
    const text = update.content?.type === 'text' ? update.content.text || '' : ''
    if (kind === 'agent_message_chunk') {
      if (active.last !== 'message') active.message += 1
      active.last = 'message'
      active.messages[active.message] = (active.messages[active.message] || '') + text
      emit({ type: 'text', itemId: `${active.id}:message:${active.message}`, delta: true, text })
    } else if (kind === 'agent_thought_chunk') {
      if (active.last !== 'thought') active.thought += 1
      active.last = 'thought'
      emit({ type: 'thinking', itemId: `${active.id}:thought:${active.thought}`, delta: true, text })
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      active.last = 'tool'
      emit({ type: 'tool_call', itemId: update.toolCallId, name: update.title || update.kind,
        input: update.rawInput, status: update.status, output: toolOutput(update) })
    } else if (kind === 'plan') {
      active.last = 'plan'
      emit({ type: 'plan', itemId: `${active.id}:plan`,
        plan: (update.entries || []).map((entry) => ({ step: entry.content, status: entry.status })) })
    } else if (kind === 'usage_update') {
      emit({ type: 'context', context: { usedTokens: update.used, maxTokens: update.size } })
    } else if (kind === 'current_mode_update') {
      currentMode = update.currentModeId
      emit({ type: 'status', status: `Mode: ${update.currentModeId}` })
    }
  }

  const connect = async (settings = {}) => {
    if (!client) {
      client = createClient({
        model: settings.model, cwd: settings.cwd, onPermission,
        onFailure: (err) => finish('error', err.message),
      })
    }
    await client.initialize()
    return client
  }

  const applyMode = async (mode) => {
    const next = providerMode(provider, mode).nativeMode
    if (next === currentMode) return
    await client.setMode(sessionId, next)
    currentMode = next
  }

  const open = async (id, settings = {}) => {
    if (Array.isArray(settings.tools) && settings.tools.length) {
      throw new Error(`${label} does not support the Cursor tools allowlist. Use native plan mode for read-only decomposition.`)
    }
    const session = await openSession(await connect(settings), id, settings, mcpServers)
    sessionId = session.sessionId
    selectedModel = session.selectedModel
    currentMode = null
    await applyMode(settings.mode)
  }

  const send = async (prompt, { mode = 'agent', logicalMode = mode, onEvent, instructions, promptProvenance, promptContext = {}, images = [] } = {}) => {
    if (!sessionId) throw new Error(`${label} session not created`)
    if (active && !active.done) throw new Error(`${label} turn already running`)
    client.assertImageSupport(images)
    await applyMode(mode)
    const wait = new Promise((resolve) => {
      active = { id: `${provider}_${crypto.randomBytes(8).toString('hex')}`, emit: onEvent || (() => {}), resolve, mode,
        startedAt: Date.now(), done: false, messages: [], message: -1, thought: -1, last: null, usage: null }
    })
    const turn = active
    emit({ type: 'status', status: 'running' })
    const composed = tools.summaryOnly ? require('../../prompt/provenance').supplied(prompt, promptProvenance)
      : composePromptWithProvenance(prompt, { mode, logicalMode, model: selectedModel, instructions, provider, promptProvenance, promptContext })
    emit(capture(composed, { provider, providerAgentId: sessionId, images: imageMetadata(images) }))
    client.prompt(sessionId, composed.text, onUpdate, { images }).then((response) => {
      if (turn !== active) return
      const usage = normalizeUsage(response?.usage ?? response?._meta?.usage)
      if (usage) {
        turn.usage = usage
        emit({ type: 'usage', usage })
      }
      const reason = response?.stopReason
      finish(stopStatus(reason), stopStatus(reason) === 'error' ? `${label} stopped: ${reason || 'unknown reason'}` : null)
    }, (err) => {
      if (turn === active) finish('error', err.message)
    })
    const cancel = async () => {
      if (turn.done) return
      turn.cancelTimer = setTimeout(() => {
        finish('cancelled')
        client?.close().catch(() => {})
      }, 5000)
      try { client.cancel(sessionId) } catch (err) { finish('error', err.message) }
    }
    return { cancel, wait: () => wait, runId: turn.id, providerRunId: turn.id }
  }

  const close = async () => {
    finish('cancelled')
    await client?.close()
    client = null
  }

  const fork = async () => {
    throw Object.assign(new Error(`${label} native conversation fork is not supported by this driver`), { code: 'PROVIDER_FORK_UNSUPPORTED' })
  }

  return { create: (settings) => open(null, settings), resume: open, fork,
    resolvedSettings: () => ({ model: selectedModel }),
    send, steer: send, listModels: async () => listModels(await connect()), providerAgentId: () => sessionId, close }
}

module.exports = { createAcpDriver }
