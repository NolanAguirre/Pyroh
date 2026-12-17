const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const config = require('../../config')
const { createTransport } = require('./codexTransport')
const { createCapture } = require('./codexTelemetry')
const { createReader, requestUsage } = require('./codexEvidence')
const { normalizeCodexOptions } = require('./codexOptions')
const { composePromptWithProvenance } = require('../modes')
const { capture } = require('../../prompt/provenance')
const { imageMetadata } = require('../images')
const { providerMode } = require('../providerModes')
const prompts = require('../../prompts')

const sandboxTypes = { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess' }
const approvalTypes = { 'on-request': 'on-request', never: 'never', untrusted: 'untrusted' }
const approvalFor = (mode, configured) => approvalTypes[providerMode('codex', mode).approvalPolicy || configured]
const ASK_TOOL_NAME = 'harness_ask_user'
const askTool = (context = {}) => ({
  name: ASK_TOOL_NAME,
  description: prompts.text('askUserCodex', 'codex', context),
  inputSchema: {
    type: 'object', properties: {
      question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } },
      allowMultiple: { type: 'boolean' },
    }, required: ['question'], additionalProperties: false,
  },
})

// Codex's output token count already includes reasoning tokens.
const normalizeUsage = (usage) => usage ? {
  inputTokens: usage.inputTokens || 0,
  outputTokens: usage.outputTokens || 0,
  cacheReadTokens: usage.cachedInputTokens || 0,
  cacheWriteTokens: usage.cacheWriteInputTokens || 0,
  reasoningTokens: usage.reasoningOutputTokens || 0,
  totalTokens: usage.totalTokens ?? ((usage.inputTokens || 0) + (usage.outputTokens || 0)),
} : null

const createDriver = ({ tools = {}, codex = {}, writeDir = config.writeDir, requestEvidence } = {}) => {
  const options = normalizeCodexOptions(codex)
  const harnessMcp = Array.isArray(tools.mcpServers) ? tools.mcpServers : []
  const harnessMcpNames = harnessMcp.map((server) => server.name)
  let transport = null
  let telemetry = null
  let threadId = null
  let threadOptions = {}
  let selectedModel = null
  let selectedEffort = null
  let active = null
  let cumulativeUsage = null
  let forking = false
  let forkAttempted = false
  const serverRequests = new Map()
  const diagnostics = []
  const turns = new Map()
  let rollout = null
  let pendingRollout = []
  let evidenceTimer = null

  const emit = (event, turn = active) => turn?.emit({ provider: 'codex', providerAgentId: turn.threadId,
    runId: turn.id, providerRunId: turn.id, segmentId: turn.evidenceSegmentId, ...event })
  const emitEvidence = (event, turn = active) => {
    if (!turn || turn.evidence.has(event.evidenceId)) return
    turn.evidence.add(event.evidenceId)
    emit(event, turn)
  }
  const recordResponse = (responseId, usage, provenance, observedAt = Date.now(), turn = active) => {
    if (!turn?.id || typeof responseId !== 'string' || !responseId) return
    const previous = turn.responses.get(responseId)
    const supplied = requestUsage(usage)
    const merged = Object.fromEntries(Object.entries(supplied).map(([key, value]) => [key, value ?? previous?.usage[key] ?? null]))
    const sources = [...new Set([...(previous?.sources || []), provenance])]
    const fingerprint = JSON.stringify([merged, sources])
    if (previous?.fingerprint === fingerprint) return
    turn.responses.set(responseId, { usage: merged, sources, fingerprint })
    emit({ type: 'model_request', version: 2, requestId: responseId, responseId,
      evidenceScopeId: JSON.stringify([threadId, turn.id]), status: 'completed', observedAt,
      model: turn.model, usage: merged, sources, provenance,
      startedAt: null, durationMs: null,
      timingSemantics: 'response completion evidence; request start and latency unavailable' }, turn)
  }
  const turnEvent = (status, source, turn = active) => {
    const eventId = `${turn.evidenceSegmentId}:turn:${status}`
    if (turn.lifecycle.has(eventId)) return
    turn.lifecycle.add(eventId)
    const observedAt = Date.now()
    emit({ type: 'agent_turn', eventId, status, observedAt, model: turn.model,
      reasoningEffort: turn.effort, startedAt: turn.startedAt,
      endedAt: ['completed', 'cancelled', 'error'].includes(status) ? observedAt : null,
      durationMs: ['completed', 'cancelled', 'error'].includes(status) ? observedAt - turn.startedAt : null,
      provenance: source, timingSemantics: 'harness observed turn lifecycle; not model request latency' }, turn)
  }
  const bindTurn = (turn, id) => {
    if (typeof id !== 'string' || !id) throw new Error('Codex did not return a turn id')
    if (turn.id && turn.id !== id) throw new Error('Codex returned a different turn id')
    const owner = turns.get(id)
    if (owner && owner !== turn) throw new Error('Codex returned a turn id owned by another turn')
    turn.id = id
    turns.set(id, turn)
    telemetry?.bindTurn(turn.evidenceSegmentId, id)
    turn.releaseOwnership()
  }
  const captureIssue = (source, issue, turn = active) => {
    if (!turn) return
    emitEvidence({ type: 'model_request_evidence', version: 2, kind: 'capture_issue',
      evidenceId: `${turn.evidenceSegmentId}:${source}:${issue}`, observedAt: Date.now(),
      provenance: source, limitation: issue }, turn)
  }
  const drainEvidence = (owner = active) => {
    if (rollout) {
      const batch = rollout.read()
      if (batch.issue) captureIssue('codex rollout', batch.issue, owner)
      if (batch.remaining) captureIssue('codex rollout', 'Unread bytes remain after bounded drain', owner)
      if (batch.skipped) captureIssue('codex rollout', 'Malformed or oversized records skipped', owner)
      const records = [...pendingRollout, ...batch.records]
      pendingRollout = []
      for (const record of records) {
        if (record?.type !== 'token_usage_record') continue
        const value = record.payload
        if (value?.thread_id !== threadId || !value.turn_id || !value.response_id) continue
        const turn = turns.get(value.turn_id)
        if (!turn) {
          if (active && !active.id && pendingRollout.length < 1024) pendingRollout.push(record)
          continue
        }
        const usage = requestUsage(value.usage)
        const turnUsage = requestUsage(value.turn_token_usage)
        const threadUsage = requestUsage(value.thread_token_usage)
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify([usage, turnUsage, threadUsage])).digest('hex')
        const occurredAt = Date.parse(record.timestamp)
        emitEvidence({ type: 'model_request_evidence', version: 2, kind: 'response_usage',
          evidenceId: `${threadId}:${turn.id}:${value.response_id}:${fingerprint}`,
          responseId: value.response_id, providerSessionId: value.session_id || null,
          rootTurnId: value.root_turn_id || null, observedAt: Date.now(),
          occurredAt: Number.isFinite(occurredAt) ? occurredAt : null,
          usage, turnUsage, threadUsage, provenance: 'codex rollout:token_usage_record',
          timingSemantics: 'provider usage record timestamp; not request duration' }, turn)
        recordResponse(value.response_id, value.usage, 'codex rollout:token_usage_record', Date.now(), turn)
      }
    }
    if (telemetry) {
      const evidence = telemetry.drain()
      const bySegment = new Map([...turns.values()].map(turn => [turn.evidenceSegmentId, turn]))
      for (const [segmentId, records] of evidence.bySegment) {
        const turn = bySegment.get(segmentId)
        if (turn) for (const record of records) emitEvidence(record, turn)
      }
      for (const issue of evidence.issues) captureIssue('codex OTLP', issue, owner)
    }
  }
  const drainSafely = (turn = active) => {
    try { drainEvidence(turn) }
    catch (err) { captureIssue('codex capture', err.code || 'Evidence unavailable', turn) }
  }
  const toolEvent = (item, completed, source = 'codex app-server:item', turn = active) => {
    const key = item.id
    if (!key) return
    const previous = turn.executions.get(key)
    if (previous?.completed || (!completed && previous)) return
    const observedAt = Date.now()
    const startedAt = previous?.startedAt ?? (completed ? null : observedAt)
    const execution = { startedAt, completed, name: item.tool || item.type }
    turn.executions.set(key, execution)
    emit({ type: 'tool_execution', itemId: key, eventId: `${turn.evidenceSegmentId}:${key}:${completed ? 'end' : 'start'}`,
      name: execution.name, toolType: item.type, status: item.status || (completed ? 'completed' : 'started'),
      observedAt, startedAt, endedAt: completed ? observedAt : null,
      durationMs: Number.isFinite(item.durationMs) && item.durationMs >= 0 ? item.durationMs : null,
      observedDurationMs: completed && startedAt !== null ? observedAt - startedAt : null,
      exitCode: Number.isInteger(item.exitCode) ? item.exitCode : null,
      processId: typeof item.processId === 'string' || Number.isInteger(item.processId) ? item.processId : null,
      server: item.server || null, hasError: Boolean(item.error),
      cwd: typeof item.cwd === 'string' ? item.cwd : null,
      commandActionTypes: Array.isArray(item.commandActions) ? item.commandActions
        .map(action => action?.type).filter(value => typeof value === 'string') : null,
      changedFiles: Array.isArray(item.changes) ? item.changes.length : null,
      relatedAgentIds: Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds
        .filter(value => typeof value === 'string') : null,
      provenance: source, timingSemantics: 'provider duration when supplied; observed duration uses item notifications' }, turn)
  }
  const clearRequests = (turn) => {
    for (const [id, controller] of serverRequests) {
      if (turn && controller.turn !== turn) continue
      serverRequests.delete(id)
      controller.closeTelemetry?.('cancelled')
      controller.abort()
    }
  }
  const finish = (turn, status, error = null, source = 'harness turn result') => {
    if (!turn || turn.done) return
    turn.done = true
    turn.notifications = []
    turn.releaseOwnership()
    drainSafely(turn)
    telemetry?.endSegment(turn.evidenceSegmentId, status)
    clearTimeout(turn.cancelTimer)
    clearRequests(turn)
    for (const [id, execution] of turn.executions) {
      if (!execution.completed) toolEvent({ id, type: execution.name,
        status: status === 'completed' ? 'unknown' : status }, true, 'harness turn ended without item completion', turn)
    }
    turnEvent(status, source, turn)
    const messages = [...turn.messages.values()]
    const finals = messages.filter((item) => item.phase === 'final_answer')
    const result = {
      status,
      result: turn.plan || (finals.length ? finals : messages).map((item) => item.text).join('\n\n'),
      usage: turn.usage,
      providerUsage: turn.providerUsage,
      durationMs: Date.now() - turn.startedAt,
      error,
    }
    emit({ type: 'result', ...result }, turn)
    turn.resolve(result)
  }

  const onNotification = (method, params) => {
    if (method === 'serverRequest/resolved') {
      const controller = serverRequests.get(params.requestId)
      controller?.closeTelemetry?.('resolved')
      controller?.abort()
      serverRequests.delete(params.requestId)
      return
    }
    if (method === 'rawResponse/completed' && params.threadId === threadId && turns.has(params.turnId)) {
      recordResponse(params.responseId, params.usage, 'codex app-server:rawResponse/completed', Date.now(), turns.get(params.turnId))
      return
    }
    if (method === 'thread/tokenUsage/updated' && (!threadId || params.threadId === threadId)) {
      if (!active && !forking) cumulativeUsage = params.tokenUsage?.total || cumulativeUsage
    }
    if (params.threadId && params.threadId !== threadId) return
    const eventTurnId = params.turnId || params.turn?.id
    if (!eventTurnId && (method === 'warning' || method === 'configWarning')) {
      const message = params.message || params.summary
      diagnostics.push(message)
      if (active && !active.done) emit({ type: 'status', status: message }, active)
      return
    }
    // Only the start response establishes ownership. Late events cannot bind a
    // pending turn, and events without a turn id cannot be safely attributed.
    if (!eventTurnId) return
    const owner = turns.get(eventTurnId)
    if (owner) {
      if (owner === active && !owner.done) handleNotification(method, params, owner)
      return
    }
    if (active && !active.done && !active.id) active.notifications.push({ method, params })
  }

  const handleNotification = (method, params, turn) => {
    if (turn !== active || turn.done || (params.turnId || params.turn?.id) !== turn.id) return
    const sendEvent = event => emit(event, turn)
    const evidence = event => emitEvidence(event, turn)
    if (method === 'turn/started') {
      turnEvent('started', 'codex app-server:turn/started', turn)
      sendEvent({ type: 'status', status: 'running' })
    }
    else if (method === 'rawResponse/completed') {
      // This optional notification exists in the installed app-server schema.
      // Require explicit ownership; never count a native child or an unbound
      // response. Its delivery contract does not establish full loop coverage.
      if (params.threadId !== threadId || !params.turnId || params.turnId !== turn.id
        || typeof params.responseId !== 'string' || !params.responseId) return
      recordResponse(params.responseId, params.usage, 'codex app-server:rawResponse/completed', Date.now(), turn)
    }
    else if (method === 'turn/completed') {
      const status = params.turn.status
      finish(turn, status === 'completed' ? 'completed' : status === 'interrupted' ? 'cancelled' : 'error',
        status === 'failed' ? params.turn.error?.message || 'Codex turn failed' : null, 'codex app-server:turn/completed')
    } else if (method === 'error') {
      sendEvent({ type: 'error', message: params.error?.message || 'Codex error' })
    } else if (method === 'warning' || method === 'configWarning') {
      sendEvent({ type: 'status', status: params.message || params.summary })
    } else if (method === 'thread/tokenUsage/updated') {
      // `last` measures active context; `total` accumulates billable usage.
      const snapshot = params.tokenUsage
      if (snapshot) {
        const fingerprint = crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')
        evidence({ type: 'model_request_evidence', version: 2, provider: 'codex',
          kind: 'token_usage_snapshot', evidenceId: `${threadId}:${turn.id}:${fingerprint}`,
          providerAgentId: threadId, observedAt: Date.now(), snapshot: {
            total: requestUsage(snapshot.total), last: requestUsage(snapshot.last),
            modelContextWindow: Number.isFinite(snapshot.modelContextWindow) ? snapshot.modelContextWindow : null,
          },
          provenance: 'codex app-server:thread/tokenUsage/updated',
          timingSemantics: 'snapshot_observed; not a unique request boundary' })
      }
      if (Number.isFinite(snapshot?.last?.totalTokens)) {
        sendEvent({ type: 'context', context: {
          usedTokens: snapshot.last.totalTokens,
          maxTokens: snapshot.modelContextWindow,
        } })
      }
      // The total grows across turns within one app-server process. Subtract the
      // starting baseline. Totals from another process are not comparable: a
      // resumed thread can report a smaller total than the one saved earlier.
      const total = params.tokenUsage?.total
      if (total) {
        cumulativeUsage = total
        turn.providerUsage = total
        if (!turn.baseline) {
          // Preserve the existing baseline estimate when no pre-turn total is
          // available. `last` is not evidence of a unique request boundary.
          turn.baseline = {}
          for (const key of Object.keys(total)) {
            turn.baseline[key] = Math.max(0, total[key] - (params.tokenUsage.last?.[key] || 0))
          }
        }
        const delta = {}
        for (const key of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'reasoningOutputTokens', 'totalTokens']) {
          delta[key] = Math.max(0, (total[key] || 0) - (turn.baseline?.[key] || 0))
        }
        turn.usage = normalizeUsage(delta)
        sendEvent({ type: 'usage', usage: turn.usage })
      }
    } else if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') {
      const key = params.itemId
      const item = turn.messages.get(key) || { text: '', phase: null }
      item.text += params.delta || ''
      turn.messages.set(key, item)
      sendEvent({ type: 'text', itemId: key, delta: true, text: params.delta || '' })
    } else if (method === 'item/reasoning/summaryTextDelta') {
      sendEvent({ type: 'thinking', itemId: `${params.itemId}:${params.summaryIndex || 0}`, delta: true, text: params.delta || '' })
    } else if (method === 'item/commandExecution/outputDelta') {
      sendEvent({ type: 'tool_call', itemId: params.itemId, outputDelta: params.delta || '' })
    } else if (method === 'turn/plan/updated') {
      sendEvent({ type: 'plan', itemId: 'turn-plan', plan: params.plan, explanation: params.explanation })
    } else if (method === 'turn/diff/updated') {
      sendEvent({ type: 'diff', itemId: 'turn-diff', diff: params.diff })
    } else if (method === 'model/rerouted') {
      sendEvent({ type: 'agent_turn', status: 'model_changed', observedAt: Date.now(),
        model: params.toModel || null, previousModel: params.fromModel || turn.model,
        provenance: 'codex app-server:model/rerouted' })
      turn.model = params.toModel || turn.model
      sendEvent({ type: 'status', status: `Model changed: ${params.fromModel} → ${params.toModel} (${params.reason})` })
    } else if (method === 'item/started' || method === 'item/completed') {
      const item = params.item
      if (!item) return
      turn.items.set(item.id, item)
      const completed = method === 'item/completed'
      if (!['agentMessage', 'plan', 'reasoning', 'userMessage', 'contextCompaction'].includes(item.type)) {
        toolEvent(item, completed, 'codex app-server:item', turn)
      }
      if (item.type === 'agentMessage' || item.type === 'plan') {
        if (!completed) return
        turn.messages.set(item.id, { text: item.text || '', phase: item.phase })
        if (item.type === 'plan') turn.plan = item.text
        sendEvent({ type: 'text', itemId: item.id, replace: true, text: item.text || '' })
      } else if (item.type === 'reasoning' || item.type === 'userMessage') {
        return
      } else if (item.type === 'contextCompaction') {
        sendEvent({ type: 'context', context: { usedTokens: null,
          status: completed ? 'awaiting_update' : 'compacting' } })
        sendEvent({ type: 'status', status: completed ? 'Context compacted' : 'Compacting context' })
      } else {
        sendEvent({ type: 'tool_call', itemId: item.id, name: item.tool || item.type,
          input: item.arguments || item.command || item.changes || item.query || item,
          status: item.status || (completed ? 'completed' : 'started'),
          output: item.aggregatedOutput ?? item.result ?? item.contentItems,
          error: item.error, exitCode: item.exitCode })
      }
    }
  }

  const ask = async (question, signal) => {
    if (signal.aborted) throw new Error('Codex request cancelled')
    if (typeof tools.askUser !== 'function') throw new Error('Human input is unavailable for this turn')
    return tools.askUser({ id: `q_${crypto.randomBytes(12).toString('hex')}`, ...question }, { signal })
  }

  const handleRequest = async ({ method, params }, signal, turn) => {
    if (method === 'item/tool/requestUserInput') {
      const answers = {}
      for (const q of params.questions || []) {
        const value = await ask({ question: q.question, options: (q.options || []).map((o) => o.label),
          optionDescriptions: (q.options || []).map((o) => o.description || ''), secret: Boolean(q.isSecret) }, signal)
        answers[q.id] = { answers: (Array.isArray(value) ? value : [value]).map(String) }
      }
      return { answers }
    }
    if (method === 'item/tool/call') {
      if (params.tool !== ASK_TOOL_NAME) throw new Error(`Unsupported Codex dynamic tool: ${params.tool}`)
      const input = typeof params.arguments === 'string' ? JSON.parse(params.arguments) : params.arguments
      const value = await ask(input, signal)
      return { success: true, contentItems: [{ type: 'inputText', text: typeof value === 'string' ? value : JSON.stringify(value) }] }
    }
    const policy = providerMode('codex', turn.mode)
    const readOnly = tools.restrictedChild || policy.tools.permissions === 'deny'
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      if (tools.summaryOnly) return { decision: 'decline' }
      const command = method === 'item/commandExecution/requestApproval'
      const acceptable = !params.availableDecisions || params.availableDecisions.includes('accept')
      // Codex uses commandExecution for reads too, so restricted children may
      // run commands inside their read-only sandbox. Decline file changes and
      // any request that would widen the sandbox: a retry after a sandbox
      // denial carries a reason, and the others carry permission or network
      // context.
      if (tools.restrictedChild) {
        const widens = !command || params.reason || params.additionalPermissions || params.networkApprovalContext
        return { decision: !widens && acceptable ? 'accept' : 'decline' }
      }
      // Ask relies on its prompt for command intent.
      const action = command ? policy.tools.commands : policy.tools.fileChanges
      if (action === 'allow') return { decision: acceptable ? 'accept' : 'decline' }
      if (action === 'deny') return { decision: 'decline' }
      const choices = (params.availableDecisions || ['accept', 'decline', 'cancel'])
        .filter((value) => typeof value === 'string' && ['accept', 'acceptForSession', 'decline', 'cancel'].includes(value))
      const labels = { accept: 'Allow once', acceptForSession: 'Allow for session', decline: 'Decline', cancel: 'Cancel turn' }
      const item = turn.items.get(params.itemId)
      const details = { command: params.command || item?.command, cwd: params.cwd,
        changes: item?.changes, grantRoot: params.grantRoot,
        network: params.networkApprovalContext, additionalPermissions: params.additionalPermissions }
      const value = await ask({ kind: 'approval', allowFreeText: false,
        question: params.reason || (params.networkApprovalContext ? 'Allow this network access?' : 'Approve this operation?'),
        details, options: choices.map((choice) => labels[choice]) }, signal)
      const decision = choices.find((choice) => labels[choice] === value)
      if (!decision) throw new Error('Invalid approval decision')
      return { decision }
    }
    if (method === 'item/permissions/requestApproval') {
      if (readOnly) return { permissions: {}, scope: 'turn' }
      const value = await ask({ kind: 'approval', allowFreeText: false, question: params.reason || 'Grant these permissions for this turn?',
        details: { cwd: params.cwd, permissions: params.permissions }, options: ['Allow for this turn', 'Decline'] }, signal)
      return { permissions: value === 'Allow for this turn' ? params.permissions : {}, scope: 'turn' }
    }
    if (method === 'mcpServer/elicitation/request') {
      if (harnessMcpNames.includes(params.serverName)) return { action: 'accept', content: params.mode === 'url' ? null : {} }
      const choice = await ask({ kind: 'approval', allowFreeText: false, question: params.message,
        details: params.mode === 'url' ? { url: params.url } : { schema: params.requestedSchema },
        options: ['Continue', 'Decline', 'Cancel'] }, signal)
      if (choice !== 'Continue') return { action: choice === 'Cancel' ? 'cancel' : 'decline', content: null }
      if (params.mode === 'url') return { action: 'accept', content: null }
      const value = await ask({ question: 'Enter the requested form values as JSON.', details: params.requestedSchema, options: [] }, signal)
      return { action: 'accept', content: typeof value === 'string' ? JSON.parse(value) : value }
    }
    throw new Error(`Unsupported Codex server request: ${method}`)
  }

  const onRequest = (message) => {
    const controller = new AbortController()
    const turn = active
    const p = message.params || {}
    // MCP elicitation can be scoped to the connection instead of a turn. It
    // never establishes turn ownership, but its handler still belongs to the
    // turn that received it and is cancelled with that turn.
    const connectionRequest = message.method === 'mcpServer/elicitation/request' && !p.turnId
    // Unknown ids wait for the start response without granting ownership or
    // prompting the user. Each turn has its own queue so old handlers cannot
    // block a newer turn, even when they are slow to acknowledge cancellation.
    const matches = turn && !turn.done && !turn.cancelRequested && (!p.threadId || p.threadId === turn.threadId)
      && (connectionRequest || (typeof p.turnId === 'string' && p.turnId
        && (turn.id ? p.turnId === turn.id : !turns.has(p.turnId))))
    if (!matches) return Promise.reject(new Error('No matching active Codex turn'))
    if (serverRequests.has(message.id)) return Promise.reject(new Error('Duplicate Codex server request id'))
    controller.turn = turn
    const receivedAt = Date.now()
    let startedAt = null
    let settled = false
    const report = (status, result) => {
      if ((!connectionRequest && p.turnId !== turn.id) || settled) return
      const ended = !['queued', 'started'].includes(status)
      if (ended) settled = true
      const observedAt = Date.now()
      emit({ type: 'tool_execution', kind: 'server_request',
        eventId: `${turn.evidenceSegmentId}:server:${message.id}:${status}`,
        itemId: `server-request:${message.id}`, relatedItemId: p.itemId || null,
        requestId: message.id, method: message.method, name: p.tool || message.method,
        providerAgentId: p.threadId || null, providerRunId: p.turnId || null,
        attribution: p.threadId === turn.threadId && p.turnId === turn.id ? 'thread_and_turn' : 'unattributed',
        status, receivedAt, startedAt, observedAt, endedAt: ended ? observedAt : null,
        queueDurationMs: startedAt === null ? null : startedAt - receivedAt,
        durationMs: null, observedDurationMs: ended && startedAt !== null ? observedAt - startedAt : null,
        decision: typeof result?.decision === 'string' && ['accept', 'acceptForSession', 'decline', 'cancel'].includes(result.decision)
          ? result.decision : null,
        success: typeof result?.success === 'boolean' ? result.success : null,
        provenance: 'codex app-server server request',
        timingSemantics: 'harness observed request queue and handler execution' }, turn)
    }
    controller.closeTelemetry = status => report(status)
    serverRequests.set(message.id, controller)
    const task = turn.requestQueue.catch(() => {}).then(async () => {
      try {
        if (!connectionRequest) await turn.ownership
        if (controller.signal.aborted) return undefined
        if (active !== turn || turn.done || turn.cancelRequested || (!connectionRequest && p.turnId !== turn.id)) throw new Error('No matching active Codex turn')
        report('queued')
        startedAt = Date.now()
        report('started')
        const result = await handleRequest(message, controller.signal, turn)
        if (active !== turn || turn.done || turn.cancelRequested) controller.abort()
        report(controller.signal.aborted ? 'cancelled' : 'completed', result)
        return controller.signal.aborted ? undefined : result
      } catch (err) {
        report(controller.signal.aborted ? 'cancelled' : 'error')
        if (controller.signal.aborted) return undefined
        throw err
      } finally {
        if (serverRequests.get(message.id) === controller) serverRequests.delete(message.id)
      }
    })
    turn.requestQueue = task
    return task
  }

  const connect = async (cwd) => {
    if (transport) return
    const env = { ...process.env }
    const home = config.codexHome || (config.codexApiKey ? path.join(writeDir, 'codex-api') : null)
    if (home) {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 })
      env.CODEX_HOME = home
    }
    // Authenticate through app-server; don't pass an API key to agent shells.
    delete env.HARNESS_CODEX_API_KEY
    delete env.CODEX_API_KEY
    delete env.OPENAI_API_KEY
    if (config.codexRequestTelemetry && requestEvidence?.runId && requestEvidence?.sessionId) {
      telemetry = createCapture({ writeDir, ...requestEvidence })
    }
    transport = createTransport({ binary: config.codexBin, env, cwd, onNotification, onRequest, telemetry,
      onDiagnostic: (message) => {
        diagnostics.push(message)
        if (active && !active.done) emit({ type: 'status', status: `Codex diagnostic: ${message}` })
      },
      onFailure: (err) => finish(active, 'error', err.message) })
    await transport.start()
    if (config.codexApiKey) await transport.request('account/login/start', { type: 'apiKey', apiKey: config.codexApiKey })
    const account = await transport.request('account/read', { refreshToken: false })
    if (account.requiresOpenaiAuth && !account.account) {
      throw new Error('Codex is not signed in. Run codex login with the same CODEX_HOME, or configure HARNESS_CODEX_API_KEY.')
    }
  }

  const listModels = async () => {
    await connect()
    const models = []
    let cursor = null
    do {
      const page = await transport.request('model/list', { cursor, limit: 100, includeHidden: false })
      models.push(...page.data.map((m) => ({ id: m.model || m.id, displayName: m.displayName,
        isDefault: m.isDefault, defaultReasoningEffort: m.defaultReasoningEffort,
        supportedReasoningEfforts: m.supportedReasoningEfforts || [] })))
      cursor = page.nextCursor
    } while (cursor)
    return models.sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)))
  }

  const openThread = async (id, settings = {}, method = id ? 'thread/resume' : 'thread/start') => {
    if (Array.isArray(settings.tools)) {
      throw new Error('Codex does not support the Cursor tools allowlist. Use native plan mode for read-only decomposition.')
    }
    await connect(settings.cwd)
    const models = await listModels()
    const inheritModel = method === 'thread/fork' || settings.requireExisting
    const model = settings.model || (inheritModel ? undefined : models.find((m) => m.isDefault)?.id || models[0]?.id)
    if (!model && !inheritModel) throw new Error('No Codex models available')
    const entry = models.find((m) => m.id === model)
    if (model && !entry) throw new Error(`Codex model unavailable: ${model}`)
    if (options.reasoningEffort && entry && !entry.supportedReasoningEfforts.some((e) => e.reasoningEffort === options.reasoningEffort)) {
      throw new Error(`${model} does not support reasoning effort ${options.reasoningEffort}`)
    }
    selectedModel = model
    selectedEffort = options.reasoningEffort || settings.reasoningEffort || entry?.defaultReasoningEffort || null
    threadOptions = settings
    cumulativeUsage = null
    const params = { model, cwd: settings.cwd, experimentalRawEvents: true,
      sandbox: tools.restrictedChild ? 'read-only' : providerMode('codex', settings.mode).sandbox || options.sandbox,
      approvalPolicy: approvalFor(settings.mode, options.approvalPolicy),
      approvalsReviewer: 'user',
      config: {
        web_search: tools.summaryOnly ? 'disabled' : options.webSearch,
        ...(tools.summaryOnly ? { 'features.shell_tool': false, mcp_servers: {} }
          : config.codexSystemPromptFile ? { model_instructions_file: config.codexSystemPromptFile } : {}),
        ...(options.reasoningEffort || settings.reasoningEffort ? { model_reasoning_effort: options.reasoningEffort || settings.reasoningEffort } : {}),
        ...(tools.disableNativeSpawning ? { 'features.multi_agent': false } : {}),
        // Set only Harness-owned keys so native MCP registrations remain intact.
        // Codex requires a valid transport even for disabled MCP servers.
        ...Object.fromEntries((tools.removedMcpServers || []).flatMap(name => [
          [`mcp_servers.${name}.url`, 'http://127.0.0.1:1/mcp'],
          [`mcp_servers.${name}.enabled`, false],
        ])),
        ...Object.fromEntries(harnessMcp.flatMap(server => [
          [`mcp_servers.${server.name}.url`, server.url],
          [`mcp_servers.${server.name}.enabled`, true],
        ])),
      },
      dynamicTools: typeof tools.askUser === 'function' ? [askTool({ cwd: settings.cwd, model, mode: settings.logicalMode || settings.mode || 'agent' })] : [],
    }
    if (method === 'thread/fork') {
      // Fork inherits persisted dynamic tools; the fork RPC does not accept a
      // replacement dynamicTools list. Other provider configuration is reapplied.
      delete params.dynamicTools
      forkAttempted = true
      try {
        const response = await transport.request(method, { ...params, threadId: id, excludeTurns: true })
        const childId = response?.thread?.id
        if (typeof childId !== 'string' || !childId || childId === id) {
          throw new Error('Codex did not return an independent child thread id')
        }
        threadId = childId
        rollout = typeof response.thread.path === 'string' && path.isAbsolute(response.thread.path)
          ? createReader(response.thread.path, { fromEnd: true }) : null
        selectedModel = response.model || model
        selectedEffort = options.reasoningEffort || settings.reasoningEffort || response.reasoningEffort || null
        // Do not carry source totals into the child's first turn. The first
        // token update establishes the inherited baseline using total - last.
        cumulativeUsage = null
      } catch (cause) {
        throw Object.assign(new Error(`Codex fork outcome is unknown; do not retry automatically: ${cause.message}`, { cause }), {
          code: 'PROVIDER_FORK_OUTCOME_UNKNOWN', retryable: false, sourceProviderAgentId: id,
        })
      }
    } else {
      const response = await transport.request(method, id ? { ...params, threadId: id } : params)
      threadId = response.thread.id
      rollout = typeof response.thread.path === 'string' && path.isAbsolute(response.thread.path)
        ? createReader(response.thread.path, { fromEnd: true }) : null
      selectedModel = response.model || model
      selectedEffort = options.reasoningEffort || settings.reasoningEffort || response.reasoningEffort || selectedEffort
    }
  }

  const fork = async (sourceProviderAgentId, settings = {}) => {
    if (typeof sourceProviderAgentId !== 'string' || !sourceProviderAgentId.trim()) throw new Error('Codex fork requires a source thread id')
    if (threadId || active || forking || forkAttempted) throw new Error('Codex fork requires a fresh driver; do not retry an attempted fork')
    if (settings.childProviderAgentId != null) {
      throw Object.assign(new Error('Codex thread/fork does not support preallocated child ids'), { code: 'PROVIDER_FORK_ID_UNSUPPORTED' })
    }
    forking = true
    try {
      await openThread(sourceProviderAgentId, settings, 'thread/fork')
      return threadId
    } catch (err) {
      if (!forkAttempted) err.forkOutcome = 'not_created'
      throw err
    } finally {
      forking = false
    }
  }

  const send = async (prompt, { mode = 'agent', logicalMode = mode, onEvent, outputSchema, instructions, promptProvenance, promptContext = { cwd: threadOptions.cwd }, images = [], evidenceSegmentId = crypto.randomUUID() } = {}) => {
    if (!threadId) throw new Error('Codex thread not created')
    if (active && !active.done) throw new Error('Codex turn already running')
    const turn = { id: null, threadId, emit: onEvent || (() => {}), mode, evidenceSegmentId, startedAt: Date.now(), done: false,
      messages: new Map(), items: new Map(), executions: new Map(), responses: new Map(),
      evidence: new Set(), lifecycle: new Set(), model: selectedModel, effort: selectedEffort,
      plan: '', usage: null, baseline: cumulativeUsage, providerUsage: cumulativeUsage,
      notifications: [], requestQueue: Promise.resolve(), cancelRequested: false }
    const wait = new Promise(resolve => { turn.resolve = resolve })
    turn.ownership = new Promise(resolve => { turn.releaseOwnership = resolve })
    const connection = transport
    active = turn
    telemetry?.startSegment({ segmentId: evidenceSegmentId, threadId: turn.threadId, startedAt: turn.startedAt })
    emit({ type: 'model_request_evidence', version: 2, provider: 'codex', kind: 'telemetry_capture',
      evidenceId: `${evidenceSegmentId}:telemetry`, captureId: telemetry?.id || null,
      providerAgentId: threadId, observedAt: Date.now(),
      captureStatus: telemetry ? 'configured' : 'disabled',
      provenance: 'codex OTLP JSON logs; existing harness API receiver',
      limitation: 'Exporter configuration is not proof of delivery or complete request coverage.' }, turn)
    emitEvidence({ type: 'model_request_evidence', version: 2, kind: 'rollout_capture',
      evidenceId: `${evidenceSegmentId}:rollout`, observedAt: Date.now(),
      captureStatus: rollout ? 'configured' : 'unavailable', provenance: 'codex thread.path',
      limitation: 'Only the provider-supplied local rollout is read, with bounded incremental reads. Missing or late records leave partial coverage.' }, turn)
    turnEvent('requested', 'harness turn/start', turn)
    if (!evidenceTimer) {
      evidenceTimer = setInterval(drainSafely, 500)
      evidenceTimer.unref()
    }
    const policy = providerMode('codex', mode)
    const sandbox = tools.restrictedChild ? 'read-only' : policy.sandbox || options.sandbox
    // Ask keeps shell reads available and injects the provider's no-change prompt.
    const composed = tools.summaryOnly ? require('../../prompt/provenance').supplied(prompt, promptProvenance)
      : composePromptWithProvenance(prompt, { mode, logicalMode, model: selectedModel, instructions, provider: 'codex', promptProvenance, promptContext })
    const text = composed.text
    for (const message of diagnostics) emit({ type: 'status', status: `Codex diagnostic: ${message}` }, turn)
    try {
      emit(capture(composed, { provider: 'codex', providerAgentId: turn.threadId, images: imageMetadata(images) }), turn)
      const response = await connection.request('turn/start', {
        threadId: turn.threadId, input: [
          { type: 'text', text, text_elements: [] },
          ...images.map(({ path }) => ({ type: 'localImage', path })),
        ],
        model: selectedModel, cwd: threadOptions.cwd,
        effort: selectedEffort,
        approvalPolicy: approvalFor(mode, options.approvalPolicy),
        sandboxPolicy: sandbox === 'workspace-write'
          ? { type: 'workspaceWrite', writableRoots: [threadOptions.cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
          : { type: sandboxTypes[sandbox] },
        collaborationMode: { mode: policy.nativeMode, settings: {
          model: selectedModel, reasoning_effort: selectedEffort, developer_instructions: null,
        } },
        ...(outputSchema ? { outputSchema } : {}),
      })
      bindTurn(turn, response?.turn?.id)
      const notifications = turn.notifications
      turn.notifications = []
      for (const { method, params } of notifications) {
        if ((params.turnId || params.turn?.id) === turn.id) onNotification(method, params)
      }
      if (!turn.done && active === turn) turnEvent('started', 'codex app-server:turn/start response', turn)
    } catch (err) { finish(turn, 'error', err.message) }
    const cancel = async () => {
      if (turn.done || active !== turn || turn.cancelRequested) return
      turn.cancelRequested = true
      turnEvent('cancel_requested', 'harness turn/interrupt', turn)
      clearRequests(turn)
      turn.cancelTimer = setTimeout(() => {
        if (turn.done || active !== turn) return
        connection.close().catch(() => {})
        finish(turn, 'cancelled')
      }, 5000)
      try { await connection.request('turn/interrupt', { threadId: turn.threadId, turnId: turn.id }) }
      catch (err) { finish(turn, 'error', err.message) }
    }
    return { cancel, wait: () => wait, runId: turn.id, providerRunId: turn.id }
  }

  const close = async () => {
    finish(active, 'cancelled')
    clearRequests()
    try { await transport?.close() }
    finally {
      clearInterval(evidenceTimer)
      evidenceTimer = null
      drainSafely()
      transport = null
    }
  }
  return { create: (settings) => openThread(null, settings), resume: openThread, fork,
    resolvedSettings: () => ({ model: selectedModel, reasoningEffort: selectedEffort }),
    send, steer: send, listModels, providerAgentId: () => threadId, close }
}

module.exports = { createDriver }
