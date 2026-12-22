import { randomUUID } from 'node:crypto'
import { failure, logUnexpectedError, publicError } from './errors.js'
import { conversationState, publicConversation, publicMessage, REASONING_EFFORTS } from './conversations.js'
import { createResponses } from './responses.js'
import { createSubagents } from './subagents.js'
import { createChatReader } from './chats.js'
import { expandKanbanIds } from './kanban.js'
import { createTurnQueue } from './turnQueue.js'
import { defaultEffort, modelProvider } from './modelCatalog.js'
import spellcheck from '../../../packages/spellcheck/index.js'
import { config } from './config.js'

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
  let serial = Promise.resolve()
  let worker
  let active
  let timer
  let stopping = false
  let sequence = 0n

  const serialize = operation => {
    const result = serial.then(operation)
    serial = result.catch(() => {})
    return result
  }
  const report = error => logUnexpectedError(error, { boundary: 'queue', action: 'process message' })
  const interruptMessage = 'The response was interrupted. Review saved tool activity and current files before retrying because file operations may already have completed.'
  const markInterrupted = async job => {
    await pool.query("WITH repaired AS (UPDATE chatgpt.messages SET status = 'interrupted', error = $3, updated_at = NOW() WHERE id = $1 AND conversation_id = $2 AND role = 'assistant' AND status IN ('pending', 'streaming') RETURNING conversation_id) UPDATE chatgpt.conversations SET updated_at = NOW() WHERE id IN (SELECT conversation_id FROM repaired)", [job.assistantId, job.conversationId, job.error || interruptMessage])
  }
  const discard = async job => {
    await queue.remove(job.name)
    jobs.delete(job.name)
  }
  const reconcile = async job => {
    const result = await pool.query('SELECT id, status, role, conversation_id FROM chatgpt.messages WHERE id = $1 AND NOT deleted', [job.assistantId])
    const message = result.rows[0]
    if (message && message.conversation_id === job.conversationId && message.role === 'assistant' && ['pending', 'streaming'].includes(message.status)) await markInterrupted(job)
    await discard(job)
  }

  const run = async job => {
    const id = job.conversationId
    const controller = new AbortController()
    active = { job, controller }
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
        ...(context ? { instructions: context.instructions, tools: context.tools, files_enabled: context.files_enabled } : {}),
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
      if (job.cancelled) throw failure(401, 'This account was signed out')
      untrack = oauth.track(job.accountId, controller)
      timeout = setTimeout(() => controller.abort(), 15 * 60 * 1000)
      timeout.unref()
      const account = await sessions.account(job.sessionId, job.accountId)
      const capabilities = await provider.requireModel(account, job.settings.model, job.settings.reasoningEffort)
      const providerName = capabilities.provider
      const token = providerName === 'openai' ? await oauth.accessToken(account) : null
      controller.signal.throwIfAborted()
      connection = await pool.connect()
      const lock = await connection.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [`chatgpt.turn.${id}`])
      if (!lock.rows[0].acquired) throw failure(409, 'This conversation is busy')
      locked = true
      const conversation = await conversations.get(account.id, id, connection)
      const history = await conversations.messages(id, connection)
      assistant = history.find(message => message.id === job.assistantId && message.role === 'assistant' && message.status === 'pending')
      const user = history.find(message => message.id === job.userId && message.role === 'user' && message.status === 'completed')
      if (!assistant || !user) throw failure(409, 'The queued turn is no longer available')
      // Admission is already durable. Keep the turn pending and locked while
      // correction runs, outside the admission transaction and serial queue.
      const first = !history.slice(0, history.indexOf(user)).some(message => message.role === 'user')
      const corrected = !user.content.trim() ? user.content : await correctText(user.content, { first, accountId: account.id, signal: controller.signal, maxLength: 200000 })
      controller.signal.throwIfAborted()
      if (corrected !== user.content) {
        const title = corrected.trim().replace(/\s+/g, ' ').slice(0, 80)
        await connection.query(`
          WITH corrected AS (
            UPDATE chatgpt.messages SET content = $3, updated_at = NOW()
            WHERE id = $1 AND conversation_id = $2
            RETURNING id
          )
          UPDATE chatgpt.conversations
          SET title = CASE WHEN $5 AND NOT COALESCE((provider_state->>'custom_title')::BOOLEAN, FALSE) THEN $4 ELSE title END,
              updated_at = NOW()
          WHERE id = $2 AND EXISTS (SELECT 1 FROM corrected)
        `, [user.id, id, corrected, title, history.indexOf(user) === 0])
        user.content = corrected
      }
      const replay = history.slice(0, history.indexOf(user) + 1).filter(message => message.status === 'completed' && ['user', 'assistant', 'developer'].includes(message.role))
      const content = await expandKanbanIds(user.content, { publicUrl: config.publicUrl, signal: controller.signal })
      replay[replay.length - 1] = { ...user, content }
      const input = await attachments.input(account.id, id, replay, job.settings.model)
      controller.signal.throwIfAborted()
      await connection.query("UPDATE chatgpt.messages SET status = 'streaming', updated_at = NOW() WHERE id = $1 AND status = 'pending'", [assistant.id])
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
        instructions: providerState.instructions,
        reasoningEffort: capabilities.supports_reasoning_effort === false ? null : job.settings.reasoningEffort
      }
      if (options.filesEnabled) {
        subagents = createSubagents({ run: engine.run, options, provider: providerName, userRequest: user.content, persist: persistPartial })
      }
      await engine.run({
        ...options,
        input,
        spawn: subagents?.spawn,
        chatReader: createChatReader({ conversations, accountId: account.id, workspaceId: conversation.workspace_id, conversationId: id }),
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
      else await pool.query("UPDATE chatgpt.messages SET status = $3, error = $4, updated_at = NOW() WHERE id = $1 AND conversation_id = $2 AND status IN ('pending', 'streaming')", [job.assistantId, id, terminalStatus, message])
    } finally {
      clearTimeout(timeout)
      untrack?.()
      let releaseError
      if (transactionOpen && connection) await connection.query('ROLLBACK').catch(error => { releaseError = error })
      if (locked) await connection.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [`chatgpt.turn.${id}`]).catch(error => { releaseError = error })
      connection?.release(releaseError)
      active = null
    }
  }

  const drain = async () => {
    while (!stopping) {
      const job = await serialize(async () => {
        if (stopping) return null
        const next = [...jobs.values()].find(value => value.state === 'queued')
        if (!next) return null
        // Only a durable running marker permits provider or tool execution.
        next.state = 'interrupted'
        await queue.write({ ...next, state: 'running' })
        next.state = 'running'
        return next
      }).catch(error => {
        report(error)
        return false
      })
      if (job === null) break
      if (!job) continue
      try {
        if (stopping) {
          job.state = 'queued'
          await queue.write(job)
          break
        }
        await run(job)
      } catch (error) {
        report(error)
      } finally {
        if (job.state !== 'queued') {
          job.state = 'interrupted'
          await reconcile(job).catch(report)
        }
      }
    }
  }
  const kick = () => {
    if (stopping || worker) return
    worker = drain().catch(report).finally(() => {
      worker = null
      if (!stopping && [...jobs.values()].some(job => job.state === 'queued')) kick()
    })
  }

  const send = (account, id, content, filesEnabled, model, reasoningEffort, attachmentIds = []) => serialize(async () => {
    if (stopping) throw failure(503, 'The service is stopping')
    await sessions.account(account.access_session_id, account.id)
    if (filesEnabled !== undefined && typeof filesEnabled !== 'boolean') throw failure(400, 'files_enabled must be a boolean')
    if (model !== undefined && (typeof model !== 'string' || !model || model.length > 200)) throw failure(400, 'Choose a model from the model catalog')
    if (reasoningEffort !== undefined && (typeof reasoningEffort !== 'string' || !REASONING_EFFORTS.includes(reasoningEffort))) throw failure(400, 'Choose a reasoning effort')
    if (!Array.isArray(attachmentIds)) throw failure(400, 'attachment_ids must be an array')
    if (typeof content !== 'string' || (!content.trim() && !attachmentIds.length) || content.length > 200000) throw failure(400, 'Enter a message up to 200000 characters or attach a file')
    const controller = new AbortController()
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
      const switchingToVenice = selectedModel !== conversation.model && modelProvider(selectedModel) === 'venice'
      const selectedEffort = reasoningEffort ?? (switchingToVenice ? defaultEffort(selectedModel) : conversation.reasoning_effort) ?? defaultEffort(selectedModel)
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
      await connection.query('COMMIT')
      jobs.set(job.name, job)
      return { conversation: publicConversation(changed.rows[0]), messages: [publicMessage(user.rows[0]), publicMessage(assistant.rows[0])] }
    } catch (error) {
      await connection?.query('ROLLBACK').catch(() => {})
      if (job) {
        job.state = 'interrupted'
        jobs.set(job.name, job)
        // A failed/ambiguous commit is never retried as a provider call in this runtime.
        await queue.write(job).catch(report)
        await reconcile(job).catch(report)
      }
      throw error
    } finally {
      connection?.release()
      untrack()
      kick()
    }
  })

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
      serialize(async () => {
        for (const job of jobs.values()) {
          if (job.state === 'interrupted') await reconcile(job).catch(report)
        }
      }).then(kick).catch(report)
    }, 5000)
    timer.unref()
    kick()
  }
  const cancel = (accountId, sessionId, providerName) => serialize(async () => {
    const matches = job => job.accountId === accountId && (!sessionId || job.sessionId === sessionId) && (!providerName || modelProvider(job.settings.model) === providerName)
    if (active && matches(active.job)) active.controller.abort()
    let cancellationError
    for (const job of jobs.values()) {
      if (!matches(job)) continue
      if (job.state === 'running') {
        job.cancelled = true
        continue
      }
      job.state = 'interrupted'
      job.error = providerName ? 'The model connection was disconnected before the response started.' : sessionId ? 'This device was disconnected before the response started.' : 'This account was signed out before the response started.'
      // Keep the cancellation durable even if transcript persistence is unavailable.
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
        report(error)
        if (!durable) cancellationError = error
      }
    }
    if (cancellationError) throw failure(503, 'Queued responses could not be cancelled durably. Try signing out again.')
  })
  const cancelAccount = accountId => cancel(accountId)
  const cancelSession = (accountId, sessionId) => cancel(accountId, sessionId)
  const cancelProvider = (accountId, providerName) => cancel(accountId, null, providerName)
  const stop = async () => {
    stopping = true
    clearInterval(timer)
    active?.controller.abort()
    await serial
    await worker
  }
  return { send, initialize, start, cancelAccount, cancelSession, cancelProvider, stop }
}
