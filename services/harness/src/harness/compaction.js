const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const registry = require('../registry')
const paths = require('../store/paths')
const store = require('../store/sessionStore')
const { readJson, writeJson } = require('../store/jsonFile')
const { resolveModelSetting, getModelSettings, targetOptions } = require('../store/modelSettings')
const { sessionModel } = require('../prompt/context')
const provenance = require('../prompt/provenance')

const settingId = 'new-chat:summary'
const summaryTarget = (session, writeDir, options = {}) => {
  const workspace = registry.sessionWorkspace(session)
  let explicit = targetOptions(options)
  // Use the default summarizer when the source cannot isolate a summary.
  if (['grok', 'google'].includes(session.provider) && !Object.keys(explicit).length) {
    const setting = getModelSettings({ workspace, writeDir }).settings.find(item => item.id === settingId)
    if (setting?.value.model === 'inherit') explicit = setting.default
  }
  return resolveModelSetting(settingId, { workspace, writeDir, parent: session, explicit, mode: 'plan' })
}

const due = (session, model = sessionModel(session)) => {
  const context = session.context
  if (!session.providerAgentId || context?.providerAgentId !== session.providerAgentId) return false
  if (context.provider && context.provider !== session.provider) return false
  if (context.model && model && context.model !== model) return false
  if (context.status && context.status !== 'reported') return false
  return Number.isFinite(context.usedTokens) && Number.isFinite(context.maxTokens) &&
    context.maxTokens > 0 && context.usedTokens / context.maxTokens >= 0.9
}

const transcriptEnd = (sessionId, writeDir) =>
  fs.statSync(paths.eventsFile(sessionId, writeDir), { throwIfNoEntry: false })?.size || 0

// Providers can perform multiple model requests inside one send. Intercept
// the next request after a tool result, never a partial tool or final reply.
const toolBoundary = (atLimit, signal) => {
  const active = new Set()
  let lastWasResult = false
  let inflight
  let requested = false
  const interrupt = () => {
    if (requested || !lastWasResult || active.size || !inflight || signal?.aborted || !atLimit()) return
    requested = true
    Promise.resolve(inflight.cancel()).catch(() => {})
  }
  const observe = event => {
    if (event.type === 'tool_call' && event.itemId) {
      lastWasResult = ['completed', 'failed', 'error', 'cancelled', 'declined'].includes(event.status)
      if (lastWasResult) active.delete(event.itemId)
      else active.add(event.itemId)
    } else if (['text', 'thinking', 'reasoning', 'question', 'result'].includes(event.type)) {
      lastWasResult = false
    }
    if (lastWasResult) interrupt()
  }
  return {
    observe,
    attach: handle => {
      inflight = handle
      interrupt()
    },
    interrupted: () => requested,
  }
}

// The Harness session remains the routing address for queues, child returns,
// plugin groups and links. Each conversation gets its own provider thread and
// immutable handoff record. Only the current pointer goes into the list index.
const createCompaction = ({ session, runId, writeDir, signal, onEvent }) => {
  const file = id => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid handoff ID')
    return path.join(paths.sessionDir(session.id, writeDir), 'compactions', id + '.json')
  }
  const read = pointer => {
    const record = readJson(file(pointer.id))
    if (!record?.summary || record.id !== pointer.id) throw new Error('Compacted transcript is missing')
    return record
  }
  let pending = null
  let pendingDelivery = null
  const prepare = async ({ manual, followUp = false, model } = {}) => {
    if (!runId || signal?.aborted) return false
    const source = store.loadSession(session.id, writeDir)
    const prior = source.compaction
    if (prior?.providerAgentId && prior.providerAgentId === source.providerAgentId && prior.delivery !== 'accepted') {
      if (prior.delivery === 'sending' && prior.deliveryRunId === runId) {
        throw new Error('Compacted chat delivery is uncertain. Automatic replay is blocked.')
      }
      pending = read(prior)
      return false
    }
    if (!manual && !due(source, model)) return false
    if (source.provider !== session.provider) throw new Error('Provider changed during compaction')
    const target = manual?.target || summaryTarget(source, writeDir)
    const prepared = store.loadRun(session.id, runId, writeDir)?.preparedCompaction
    if (prepared && prepared.fromProviderAgentId === source.providerAgentId && prepared.previousId === (prior?.id || null)) {
      pending = { ...read(prepared), providerAgentId: undefined }
      return true
    }
    const end = transcriptEnd(session.id, writeDir)
    onEvent?.({ type: 'status', status: 'Summarizing conversation for a fresh chat' })
    const result = await require('./compactionSummary').summarize({
      session: source, runId, writeDir, signal, target, focus: manual?.focus || '',
      previousSummary: prior ? read(prior).summary : '', start: prior?.end || 0, end,
      excludeRunId: followUp ? undefined : runId,
    })
    signal?.throwIfAborted()
    if (!result.summary?.trim()) throw new Error('Compaction returned an empty handoff')
    pending = {
      id: crypto.randomUUID(), previousId: prior?.id || null, runId, end, followUp,
      reason: manual ? 'manual' : 'automatic', provider: source.provider, model: model || sessionModel(source),
      fromProviderAgentId: source.providerAgentId, usedTokens: source.context?.usedTokens,
      maxTokens: source.context?.maxTokens, mode: manual?.mode, ...result,
    }
    writeJson(file(pending.id), pending)
    store.updateRun(session.id, runId, { preparedCompaction: {
      id: pending.id, fromProviderAgentId: pending.fromProviderAgentId, previousId: pending.previousId,
    } }, writeDir)
    return true
  }

  const commit = providerAgentId => {
    if (!pending || pending.providerAgentId) return
    if (!providerAgentId || providerAgentId === pending.fromProviderAgentId) {
      throw new Error('Compaction requires a new provider conversation')
    }
    const current = store.loadSession(session.id, writeDir)
    if (current.providerAgentId !== pending.fromProviderAgentId || current.provider !== pending.provider) {
      throw new Error('Source conversation changed during compaction')
    }
    pending = { ...pending, providerAgentId, ts: Date.now() }
    writeJson(file(pending.id), pending)
    const { summary, ...pointer } = pending
    const patch = {
      compaction: { ...pointer, delivery: pendingDelivery || 'ready', ...(pendingDelivery ? { deliveryRunId: runId } : {}) },
      providerAgentId, context: null, providerUsage: null, promptInclusions: null,
      forkHistorySeed: null, cacheConfiguration: null,
      ...(pending.mode ? { mode: pending.mode } : {}),
    }
    Object.assign(session, store.updateSession(session.id, patch, writeDir))
    store.updateRun(session.id, runId, { preparedCompaction: null, compactionId: pending.id }, writeDir)
    onEvent?.({ type: 'compaction', ...pending })
    if (pendingDelivery === 'accepted') pending = null
    pendingDelivery = null
  }

  const seed = prompt => {
    if (!pending) return prompt
    const text = 'Summary of the previous conversation. Use this as background. Follow the current message and current instructions.\n\n' + pending.summary
    return provenance.prependAfterPrefix([provenance.section('context', 'Previous chat summary', text)], prompt)
  }
  const delivery = status => {
    if (!pending) return
    // Keep the old thread intact until the first send identifies its replacement.
    if (!pending.providerAgentId) {
      pendingDelivery = status
      return
    }
    const compaction = { ...session.compaction, delivery: status, deliveryRunId: runId }
    store.updateSession(session.id, { compaction }, writeDir)
    session.compaction = compaction
    if (status === 'accepted') pending = null
  }
  return { prepare, commit, seed, delivery, hasSeed: () => Boolean(pending) }
}

module.exports = { createCompaction, due, summaryTarget, toolBoundary }
