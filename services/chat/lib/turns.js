import { randomUUID } from 'node:crypto'
import { failure, logUnexpectedError, publicError, requireUuid } from './errors.js'
import { conversationState, publicConversation, publicMessage, REASONING_EFFORTS } from './conversations.js'
import { createResponses } from './responses.js'
import { createTurnTools, prepareOpeningMessage } from './turn-tools.js'
import { createSubagents, subagentsEnabled } from './subagents.js'
import { createChatReader } from './chats.js'
import { expandKanbanIds } from './kanban.js'
import { createTurnQueue } from './turnQueue.js'
import { conversationEffort, modelProvider } from './modelCatalog.js'
import spellcheck from '../../../packages/spellcheck/index.js'
import { config } from './config.js'

// Leave room in the pool for the runtime lock, HTTP requests and nested queries.
const MAX_TURNS = 4
const MAX_ADMISSIONS = 4

export const createTurns = (pool, conversations, oauth, provider, files, sessions, stateDir, attachments, claude) => {
  const queue = createTurnQueue(stateDir)
  const jobs = new Map()
  const responses = createResponses(provider, files)
  const { correctText } = spellcheck.createSpellcheck({
    url: config.spellcheckUrl,
    timeoutMs: config.spellcheckTimeoutMs,
    ignoreWords: async ({ accountId }) => {
      const result = await pool.query('SELECT name FROM chatgpt.workspaces WHERE account_id = $1 AND NOT deleted', [accountId])
      return result.rows.flatMap(({ name }) => {
        const word = name.toLowerCase().trim()
        return [word, ...word.split(/[\s_-]+/)].filter(Boolean)
      })
    },
  })
  const admissions = new Map()
  const waiting = []
  const active = new Map()
  const retries = new Map()
  const retiring = new Map()
  const cancellations = new Set()
  let admitting = 0
  let timer
  let stopping = false
  let sequence = 0n

  const report = error => logUnexpectedError(error, { boundary: 'queue', action: 'process message' })
  const interruptMessage = 'The response was interrupted. Review saved tool activity and current files before retrying because file operations may already have completed.'
  const markInterrupted = async job => {
    await pool.query("WITH repaired AS (UPDATE chatgpt.messages SET status = 'interrupted', error = $3, updated_at = NOW() WHERE id = $1 AND conversation_id = $2 AND role = 'assistant' AND status IN ('pending', 'streaming') RETURNING conversation_id) UPDATE chatgpt.conversations SET updated_at = NOW() WHERE id IN (SELECT conversation_id FROM repaired)", [job.assistantId, job.conversationId, job.error || interruptMessage])
  }
  const discard = async job => {
    await queue.remove(job.name)
    clearTimeout(retries.get(job))
    retries.delete(job)
    jobs.delete(job.name)
  }
  const reconcile = async job => {
    const result = await pool.query('SELECT id, status, role, conversation_id FROM chatgpt.messages WHERE id = $1 AND NOT deleted', [job.assistantId])
    const message = result.rows[0]
    if (message && message.conversation_id === job.conversationId && message.role === 'assistant' && ['pending', 'streaming'].includes(message.status)) await markInterrupted(job)
    await discard(job)
  }

  const interrupt = async job => {
    let durable = false
    try {
      await queue.write(job)
      durable = true
    } catch (error) {
      report(error)
    }
    try {
      await reconcile(job)
    } catch (error) {
      if (!durable) throw error
      report(error)
    }
  }
  const retire = (job, persist = false) => {
    if (retiring.has(job)) return retiring.get(job)
    job.state = 'interrupted'
    const cleanup = persist || job.error ? interrupt(job) : reconcile(job)
    const done = cleanup.finally(() => retiring.delete(job))
    retiring.set(job, done)
    return done
  }

  const run = async (job, controller) => {
    const id = job.conversationId
    let untrack
    let connection
    let locked = false
    let assistant
    let partial = ''
    let raw = null
    let subagents
    let saving = Promise.resolve()
    let usage = null
    let lastPersisted = 0
    let lastLength = 0
    let terminalStatus = 'interrupted'
    let timeout
    let transactionOpen = false
    const providerState = job.settings.providerState
    const snapshot = () => subagents?.records.length ? { ...raw, subagents: subagents.records } : raw
    const savePartial = async force => {
      if (!assistant || (!force && Date.now() - lastPersisted < 750 && partial.length - lastLength < 4096)) return
      await connection.query("UPDATE chatgpt.messages SET content = $2, provider_response = $3, usage = $4, updated_at = NOW() WHERE id = $1 AND status = 'streaming'", [assistant.id, partial, snapshot(), usage])
      lastPersisted = Date.now()
      lastLength = partial.length
    }
    const persistPartial = force => {
      const next = saving.then(() => savePartial(force))
      saving = next.catch(() => {})
      return next
    }
    const finalize = async (status, error) => {
      await saving
      const context = raw?.request_context
      const rounds = raw?.tool_rounds || []
      const activity = rounds.findLast(round => round.usage)
      const hit = rounds.findLast(round => round.usage?.input_tokens_details?.cached_tokens > 0)
      const state = {
        ...(context ? { tools: context.tools, files_enabled: context.files_enabled } : {}),
        last_cache_activity_at: activity?.completed_at ?? providerState.last_cache_activity_at,
        last_cache_hit_at: hit?.completed_at ?? providerState.last_cache_hit_at
      }
      transactionOpen = true
      await connection.query('BEGIN')
      await connection.query('UPDATE chatgpt.messages SET content = $2, status = $3, error = $4, provider_response = $5, usage = $6, updated_at = NOW() WHERE id = $1', [assistant.id, partial, status, error || null, snapshot(), usage])
      await connection.query("UPDATE chatgpt.conversations SET provider_state = COALESCE(provider_state, '{}'::JSONB) || $2::JSONB, updated_at = NOW() WHERE id = $1", [id, state])
      await connection.query('COMMIT')
      transactionOpen = false
    }
    try {
      connection = await pool.connect()
      const lock = await connection.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [`chatgpt.turn.${id}`])
      locked = lock.rows[0].acquired
      if (stopping || controller.signal.aborted) return
      if (!locked) {
        // Leave the file queued. Other conversations can take this slot immediately.
        jobs.delete(job.name)
        jobs.set(job.name, job)
        const retry = setTimeout(() => {
          retries.delete(job)
          kick()
        }, 1000)
        retry.unref()
        retries.set(job, retry)
        return
      }
      // Only a durable running marker permits provider or tool execution.
      await queue.write({ ...job, state: 'running' })
      if (stopping && !job.error) {
        await queue.write(job)
        return
      }
      job.state = 'running'
      controller.signal.throwIfAborted()
      untrack = oauth.track(job.accountId, controller)
      timeout = setTimeout(() => controller.abort(), 15 * 60 * 1000)
      timeout.unref()
      const account = await sessions.account(job.sessionId, job.accountId, connection)
      controller.signal.throwIfAborted()
      const capabilities = await provider.requireModel(account, job.settings.model, job.settings.reasoningEffort)
      controller.signal.throwIfAborted()
      const providerName = capabilities.provider
      const token = providerName === 'openai' ? await oauth.accessToken(account) : null
      controller.signal.throwIfAborted()
      const conversation = await conversations.get(account.id, id, connection)
      const history = await conversations.messages(id, connection)
      assistant = history.find(message => message.id === job.assistantId && message.role === 'assistant' && message.status === 'pending')
      const user = history.find(message => message.id === job.userId && message.role === 'user' && message.status === 'completed')
      if (!assistant || !user) throw failure(409, 'The queued turn is no longer available')
      // Admission is already durable. Keep the turn pending and locked while
      // correction runs outside the admission transaction.
      const first = !history.slice(0, history.indexOf(user)).some(message => message.role === 'user')
      const corrected = !user.content.trim() ? user.content : await correctText(user.content, { first, accountId: account.id, signal: controller.signal, maxLength: 200000 })
      controller.signal.throwIfAborted()
      const expanded = await expandKanbanIds(corrected, { publicUrl: config.publicUrl, signal: controller.signal })
      const engine = providerName === 'claude' ? claude : responses
      const toolsEnabled = capabilities.supports_tools !== false
      const options = {
        token,
        model: job.settings.model,
        signal: controller.signal,
        accountId: account.id,
        workspaceId: conversation.workspace_id,
        toolsEnabled,
        filesEnabled: toolsEnabled && job.settings.filesEnabled,
        reasoningEffort: capabilities.supports_reasoning_effort === false ? null : job.settings.reasoningEffort
      }
      if (subagentsEnabled && options.filesEnabled) {
        subagents = createSubagents({ run: engine.run, options, provider: providerName, userRequest: corrected, persist: persistPartial })
      }
      const chatReader = createChatReader({ conversations, accountId: account.id, workspaceId: conversation.workspace_id, conversationId: id })
      const turnOptions = { ...options, spawn: subagents?.spawn, chatReader }
      // Use the same tools for the opening guidance and the first provider request.
      const preparedTools = first ? await createTurnTools({ ...turnOptions, files, first }) : undefined
      const content = preparedTools?.instructions ? [preparedTools.instructions, expanded].filter(Boolean).join('\n\n') : expanded
      controller.signal.throwIfAborted()
      if (content !== user.content) {
        const title = corrected.trim().replace(/\s+/g, ' ').slice(0, 80)
        await connection.query(`
          WITH rewritten AS (
            UPDATE chatgpt.messages SET content = $3, updated_at = NOW()
            WHERE id = $1 AND conversation_id = $2
            RETURNING id
          )
          UPDATE chatgpt.conversations
          SET title = CASE WHEN $5 AND NOT COALESCE((provider_state->>'custom_title')::BOOLEAN, FALSE) THEN $4 ELSE title END,
              updated_at = NOW()
          WHERE id = $2 AND EXISTS (SELECT 1 FROM rewritten)
        `, [user.id, id, content, title, history.indexOf(user) === 0 && corrected !== user.content && Boolean(title)])
        user.content = content
      }
      const replay = history.slice(0, history.indexOf(user) + 1).filter(message => message.status === 'completed' && ['user', 'assistant', 'developer'].includes(message.role))
      const opening = replay.findIndex(message => message.role === 'user')
      if (!first && opening >= 0) replay[opening] = prepareOpeningMessage(replay[opening])
      const input = await attachments.input(account.id, id, replay, job.settings.model)
      controller.signal.throwIfAborted()
      await connection.query("UPDATE chatgpt.messages SET status = 'streaming', updated_at = NOW() WHERE id = $1 AND status = 'pending'", [assistant.id])
      controller.signal.throwIfAborted()
      await engine.run({
        ...turnOptions,
        preparedTools,
        input,
        onDelta: async delta => {
          partial += delta
          await persistPartial(false)
        },
        onText: async (text, length) => {
          partial = partial.slice(0, partial.length - length) + text
          await persistPartial(true)
        },
        onState: async state => {
          raw = { ...state.raw, provider: providerName, model: job.settings.model }
          usage = state.usage
          terminalStatus = state.status
          await persistPartial(true)
        },
        onTool: async () => {}
      })
      controller.signal.throwIfAborted()
      await finalize('completed')
    } catch (error) {
      if (job.state === 'queued') throw error
      if (transactionOpen && connection) {
        await connection.query('ROLLBACK').catch(() => {})
        transactionOpen = false
      }
      report(error)
      if (error.providerStatus !== undefined || error.providerResponse) raw = { ...raw, body: error.providerResponse ?? null, http_status: error.providerStatus ?? error.status, request_id: error.requestId, content_type: error.contentType }
      const reason = controller.signal.aborted ? 'The response was interrupted.' : publicError(error)
      const toolGuidance = raw?.tool_activity?.length ? ' Review saved tool activity before retrying. Any completed file changes remain saved.' : ''
      const message = `${reason}${partial.trim() ? ' The partial reply was saved.' : ''}${toolGuidance}`
      if (controller.signal.aborted) terminalStatus = 'interrupted'
      else if (!assistant || error.providerResponse && terminalStatus === 'interrupted') terminalStatus = 'failed'
      if (terminalStatus === 'completed') terminalStatus = 'interrupted'
      if (assistant) await finalize(terminalStatus, message)
      else await connection.query("UPDATE chatgpt.messages SET status = $3, error = $4, updated_at = NOW() WHERE id = $1 AND conversation_id = $2 AND status IN ('pending', 'streaming')", [job.assistantId, id, terminalStatus, message])
    } finally {
      clearTimeout(timeout)
      untrack?.()
      let releaseError
      if (transactionOpen && connection) await connection.query('ROLLBACK').catch(error => { releaseError = error })
      if (locked) await connection.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [`chatgpt.turn.${id}`]).catch(error => { releaseError = error })
      connection?.release(releaseError)
    }
  }

  const processJob = async (job, controller) => {
    try {
      await run(job, controller)
      if (job.state === 'queued') return
    } catch (error) {
      report(error)
    }
    await retire(job)
  }
  const kick = () => {
    if (stopping) return
    for (const job of jobs.values()) {
      if (active.size >= MAX_TURNS) break
      const id = job.conversationId
      if (job.state !== 'queued' || job.error || retries.has(job) || active.has(id)) continue
      const controller = new AbortController()
      const done = processJob(job, controller).catch(report).finally(() => {
        active.delete(id)
        kick()
      })
      active.set(id, { job, controller, done })
    }
  }

  const admit = async (admission, account, id, content, filesEnabled, model, reasoningEffort, attachmentIds) => {
    const { controller } = admission
    controller.signal.throwIfAborted()
    await sessions.account(account.access_session_id, account.id)
    controller.signal.throwIfAborted()
    if (filesEnabled !== undefined && typeof filesEnabled !== 'boolean') throw failure(400, 'files_enabled must be a boolean')
    if (model !== undefined && (typeof model !== 'string' || !model || model.length > 200)) throw failure(400, 'Choose a model from the model catalog')
    if (reasoningEffort !== undefined && (typeof reasoningEffort !== 'string' || !REASONING_EFFORTS.includes(reasoningEffort))) throw failure(400, 'Choose a reasoning effort')
    if (!Array.isArray(attachmentIds)) throw failure(400, 'attachment_ids must be an array')
    if (typeof content !== 'string' || (!content.trim() && !attachmentIds.length) || content.length > 200000) throw failure(400, 'Enter a message up to 200000 characters or attach a file')
    const untrack = oauth.track(account.id, controller)
    let connection
    let job
    try {
      connection = await pool.connect()
      await connection.query('BEGIN')
      await conversations.get(account.id, id, connection)
      const lock = await connection.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired', [`chatgpt.turn.${id}`])
      if (!lock.rows[0].acquired) throw failure(409, 'This conversation already has a queued or running response')
      if ([...jobs.values()].some(value => value.conversationId === id)) throw failure(409, 'This conversation already has a queued or running response')
      const conversation = await conversations.get(account.id, id, connection)
      const selectedModel = model ?? conversation.model
      admission.model = selectedModel
      if (admission.cancelledProviders.has(modelProvider(selectedModel))) throw failure(409, 'The model connection was disconnected')
      controller.signal.throwIfAborted()
      const selectedEffort = reasoningEffort ?? conversationEffort(selectedModel, conversation)
      const selectedCapabilities = await provider.requireModel(account, selectedModel, selectedEffort)
      const history = await conversations.messages(id, connection)
      if (history.some(message => ['pending', 'streaming'].includes(message.status))) throw failure(409, 'This conversation already has a queued or running response')
      const attached = await attachments.prepare(account.id, id, attachmentIds, history)
      const replayAttachments = history.filter(message => message.role === 'user' && message.status === 'completed').flatMap(message => message.provider_response?.attachments || [])
      if (selectedCapabilities.provider === 'venice' && [...replayAttachments, ...attached].filter(file => file.kind === 'image').length > 10) throw failure(400, 'Venice accepts up to 10 images across the conversation. Start a new chat or choose a different model.', 'unsupported_attachment')
      if ([...replayAttachments, ...attached].some(file => !selectedCapabilities.attachment_kinds.includes(file.kind))) throw failure(400, 'This model does not support an attachment in this chat. Choose a compatible model or start a new chat with supported attachments.', 'unsupported_attachment')
      const providerState = conversationState(conversation, history)
      const userId = randomUUID()
      const assistantId = randomUUID()
      sequence += 1n
      job = {
        version: 1,
        name: `${String(sequence).padStart(20, '0')}-${assistantId}.json`,
        state: 'queued',
        accountId: account.id,
        sessionId: account.access_session_id,
        conversationId: id,
        userId,
        assistantId,
        settings: {
          model: selectedModel,
          reasoningEffort: selectedEffort,
          workspaceId: conversation.workspace_id,
          filesEnabled: filesEnabled ?? providerState.files_enabled ?? true,
          providerState
        }
      }
      const user = await connection.query("INSERT INTO chatgpt.messages (id, conversation_id, role, status, content, provider_response) VALUES ($1, $2, 'user', 'completed', $3, $4) RETURNING *", [userId, id, content, { attachments: attached }])
      const assistant = await connection.query("INSERT INTO chatgpt.messages (id, conversation_id, role, status) VALUES ($1, $2, 'assistant', 'pending') RETURNING *", [assistantId, id])
      const title = (content.trim() || attached.map(file => file.filename).join(', ')).replace(/\s+/g, ' ').slice(0, 80)
      const changed = await connection.query("UPDATE chatgpt.conversations SET title = CASE WHEN $3 AND NOT COALESCE((provider_state->>'custom_title')::BOOLEAN, FALSE) THEN $2 ELSE title END, model = $4, reasoning_effort = $5, updated_at = NOW() WHERE id = $1 RETURNING *", [id, title, history.length === 0, job.settings.model, job.settings.reasoningEffort])
      // The file is fsynced before committing the transcript or acknowledging admission.
      await queue.write(job)
      controller.signal.throwIfAborted()
      if (stopping) throw failure(503, 'The service is stopping')
      admission.committing = job
      await connection.query('COMMIT')
      jobs.set(job.name, job)
      return { conversation: publicConversation(changed.rows[0]), messages: [publicMessage(user.rows[0]), publicMessage(assistant.rows[0])] }
    } catch (error) {
      await connection?.query('ROLLBACK').catch(() => {})
      if (job) {
        // A failed/ambiguous commit is never retried as a provider call in this runtime.
        jobs.set(job.name, job)
        await retire(job, true).catch(report)
      }
      throw error
    } finally {
      connection?.release()
      untrack()
    }
  }

  const send = async (account, conversationId, content, filesEnabled, model, reasoningEffort, attachmentIds = []) => {
    if (stopping) throw failure(503, 'The service is stopping')
    const id = requireUuid(conversationId).toLowerCase()
    if (admissions.has(id)) throw failure(409, 'This conversation already has a queued or running response')
    const admission = {
      accountId: account.id,
      sessionId: account.access_session_id,
      model,
      controller: new AbortController(),
      cancelledProviders: new Set()
    }
    const submit = async () => {
      if (admitting >= MAX_ADMISSIONS) await new Promise(resolve => waiting.push(resolve))
      else admitting += 1
      try {
        return await admit(admission, account, id, content, filesEnabled, model, reasoningEffort, attachmentIds)
      } finally {
        admissions.delete(id)
        if (waiting.length) waiting.shift()()
        else admitting -= 1
        kick()
      }
    }
    admissions.set(id, admission)
    admission.done = submit()
    return admission.done
  }

  const initialize = async () => {
    const saved = await queue.initialize()
    for (const job of saved) {
      const number = BigInt(job.name.slice(0, 20))
      if (number > sequence) sequence = number
      jobs.set(job.name, job)
      if (job.state !== 'queued') {
        await reconcile(job)
        continue
      }
      const result = await pool.query("SELECT m.status FROM chatgpt.messages AS m JOIN chatgpt.messages AS u ON u.id = $2 AND u.conversation_id = m.conversation_id AND u.role = 'user' AND u.status = 'completed' AND NOT u.deleted JOIN chatgpt.conversations AS c ON c.id = m.conversation_id JOIN chatgpt.accounts AS a ON a.id = c.account_id JOIN chatgpt.local_sessions AS s ON s.id = $5 WHERE m.id = $1 AND m.conversation_id = $3 AND m.role = 'assistant' AND NOT m.deleted AND c.account_id = $4 AND NOT c.deleted AND NOT a.deleted AND NOT s.deleted AND s.expires_at > NOW()", [job.assistantId, job.userId, job.conversationId, job.accountId, job.sessionId])
      if (result.rows[0]?.status !== 'pending') await reconcile(job)
    }
    const pending = [...jobs.values()].filter(job => job.state === 'queued').map(job => job.assistantId)
    await pool.query("WITH repaired AS (UPDATE chatgpt.messages SET status = 'interrupted', error = $2, updated_at = NOW() WHERE status IN ('pending', 'streaming') AND NOT (id = ANY($1::UUID[])) RETURNING conversation_id) UPDATE chatgpt.conversations SET updated_at = NOW() WHERE id IN (SELECT conversation_id FROM repaired)", [pending, interruptMessage])
  }
  const start = () => {
    timer = setInterval(() => {
      for (const job of jobs.values()) {
        if (job.state === 'interrupted' && !retiring.has(job)) retire(job).catch(report)
      }
      kick()
    }, 5000)
    timer.unref()
    kick()
  }
  const cancelJob = async (job, message, admission) => {
    const worker = active.get(job.conversationId)
    if (worker?.job === job) {
      worker.controller.abort()
      if (job.state === 'running') return
    }
    // Block dispatch synchronously, then let any in-flight commit or marker write finish.
    job.error = message
    if (admission) await admission.done.catch(() => {})
    if (worker?.job === job) await worker.done
    if (jobs.has(job.name)) await retire(job, true)
  }
  const cancel = async (accountId, sessionId, providerName) => {
    const matches = item => item.accountId === accountId && (!sessionId || item.sessionId === sessionId)
    const message = providerName ? 'The model connection was disconnected before the response started.' : sessionId ? 'This device was disconnected before the response started.' : 'This account was signed out before the response started.'
    const tasks = []
    for (const admission of admissions.values()) {
      if (!matches(admission)) continue
      if (providerName && admission.model === undefined) {
        // The conversation's default model is resolved inside the transaction.
        admission.cancelledProviders.add(providerName)
        continue
      }
      if (providerName && modelProvider(admission.model) !== providerName) continue
      admission.controller.abort(failure(409, message))
      const job = admission.committing
      if (job && !jobs.has(job.name)) tasks.push(cancelJob(job, message, admission))
    }
    for (const job of jobs.values()) {
      if (!matches(job) || (providerName && modelProvider(job.settings.model) !== providerName)) continue
      tasks.push(cancelJob(job, message))
    }
    const done = Promise.allSettled(tasks)
    cancellations.add(done)
    const results = await done
    cancellations.delete(done)
    const failed = results.filter(result => result.status === 'rejected')
    for (const result of failed) report(result.reason)
    if (failed.length) throw failure(503, 'Queued responses could not be cancelled durably. Try signing out again.')
  }
  const cancelAccount = accountId => cancel(accountId)
  const cancelSession = (accountId, sessionId) => cancel(accountId, sessionId)
  const cancelProvider = (accountId, providerName) => cancel(accountId, null, providerName)
  const stop = async () => {
    stopping = true
    clearInterval(timer)
    for (const retry of retries.values()) clearTimeout(retry)
    retries.clear()
    for (const admission of admissions.values()) admission.controller.abort(failure(503, 'The service is stopping'))
    for (const worker of active.values()) worker.controller.abort()
    await Promise.allSettled([
      ...Array.from(admissions.values(), admission => admission.done),
      ...Array.from(active.values(), worker => worker.done),
      ...retiring.values(),
      ...cancellations
    ])
  }
  return { send, initialize, start, cancelAccount, cancelSession, cancelProvider, stop }
}
