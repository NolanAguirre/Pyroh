import { randomUUID } from 'node:crypto'
import { failure, logUnexpectedError, publicError } from './errors.js'
import { conversationState, publicConversation, publicMessage } from './conversations.js'
import { createResponses } from './responses.js'

export const createTurns = (pool, conversations, oauth, provider, files) => {
  const active = new Map()
  const responses = createResponses(provider, files)
  let stopping = false

  const send = async (request, response, account, id, content, filesEnabled) => {
    if (stopping) throw failure(503, 'The service is stopping')
    if (filesEnabled !== undefined && typeof filesEnabled !== 'boolean') throw failure(400, 'files_enabled must be a boolean')
    if (typeof content !== 'string' || !content.trim() || content.length > 200000) throw failure(400, 'Enter a message between 1 and 200000 characters')
    await conversations.get(account.id, id)
    if (active.has(id)) throw failure(409, 'This conversation already has a response in progress')
    if (active.size >= 8) throw failure(429, 'Too many responses are in progress. Try again shortly.')
    const controller = new AbortController()
    let finish
    const settled = new Promise(resolve => { finish = resolve })
    active.set(id, { controller, settled })
    let untrack
    let connection
    let locked = false
    let assistant
    let conversation
    let providerState
    let partial = ''
    let raw = null
    let usage = null
    let lastPersisted = 0
    let lastLength = 0
    let terminalStatus = 'interrupted'
    let browserConnected = !response.destroyed
    let streamStarted = false
    let heartbeat
    let timeout
    let transactionOpen = false

    const emit = (event, data) => {
      if (!browserConnected || response.destroyed || response.writableEnded) return
      // Slow or closed browsers can reconnect to the database transcript.
      if (response.writableLength > 1024 * 1024) {
        browserConnected = false
        response.destroy()
        return
      }
      response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
    const persistPartial = async force => {
      if (!assistant || (!force && Date.now() - lastPersisted < 750 && partial.length - lastLength < 4096)) return
      await connection.query("UPDATE chatgpt.messages SET content = $2, provider_response = $3, usage = $4, updated_at = NOW() WHERE id = $1 AND status = 'streaming'", [assistant.id, partial, raw, usage])
      lastPersisted = Date.now()
      lastLength = partial.length
    }
    const finalize = async (status, error) => {
      const context = raw?.request_context
      const rounds = raw?.tool_rounds || []
      const activity = rounds.findLast(round => round.usage)
      const hit = rounds.findLast(round => round.usage?.input_tokens_details?.cached_tokens > 0)
      const state = {
        ...providerState,
        ...(context ? { instructions: context.instructions, tools: context.tools, files_enabled: context.files_enabled } : {}),
        last_cache_activity_at: activity?.completed_at ?? providerState.last_cache_activity_at,
        last_cache_hit_at: hit?.completed_at ?? providerState.last_cache_hit_at,
        ...(status === 'completed' && providerState.mode === 'native' ? { previous_response_id: raw.id, head_message_id: assistant.id } : {})
      }
      transactionOpen = true
      await connection.query('BEGIN')
      const saved = await connection.query('UPDATE chatgpt.messages SET content = $2, status = $3, error = $4, provider_response = $5, usage = $6, updated_at = NOW() WHERE id = $1 RETURNING *', [assistant.id, partial, status, error || null, raw, usage])
      const changed = await connection.query("UPDATE chatgpt.conversations SET provider_state = COALESCE(provider_state, '{}'::JSONB) || $2::JSONB, updated_at = NOW() WHERE id = $1 RETURNING *", [id, state])
      await connection.query('COMMIT')
      transactionOpen = false
      assistant = saved.rows[0]
      conversation = changed.rows[0]
    }
    const disconnected = () => { browserConnected = false }
    response.on('close', disconnected)
    response.on('error', disconnected)

    try {
      untrack = oauth.track(account.id, controller)
      const token = await oauth.accessToken(account)
      connection = await pool.connect()
      const lock = await connection.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired', [`chatgpt.turn.${id}`])
      if (!lock.rows[0].acquired) throw failure(409, 'This conversation already has a response in progress')
      locked = true
      conversation = await conversations.get(account.id, id, connection)
      const history = await conversations.messages(id, connection)
      providerState = conversationState(conversation, history)
      filesEnabled ??= providerState.files_enabled ?? true
      const headIndex = providerState.previous_response_id ? history.findIndex(message => message.id === providerState.head_message_id) : -1
      if (providerState.mode === 'native' && providerState.previous_response_id && headIndex < 0) throw failure(409, 'The saved native context is unavailable. Explicitly fork using replay compatibility to continue.', 'native_context_unavailable')
      const contextHistory = providerState.mode === 'native' && providerState.previous_response_id ? history.slice(headIndex + 1) : history
      const input = contextHistory.filter(message => message.status === 'completed' && ['user', 'assistant', 'developer'].includes(message.role)).flatMap(message => {
        if (message.role === 'assistant' && Array.isArray(message.provider_response?.context_output)) return message.provider_response.context_output
        return [{ role: message.role, content: message.content }]
      })
      input.push({ role: 'user', content })
      if (controller.signal.aborted) throw failure(401, 'This account was signed out')
      transactionOpen = true
      await connection.query('BEGIN')
      const user = await connection.query("INSERT INTO chatgpt.messages (id, conversation_id, role, status, content) VALUES ($1, $2, 'user', 'completed', $3) RETURNING *", [randomUUID(), id, content])
      const placeholder = await connection.query("INSERT INTO chatgpt.messages (id, conversation_id, role, status) VALUES ($1, $2, 'assistant', 'streaming') RETURNING *", [randomUUID(), id])
      assistant = placeholder.rows[0]
      const title = content.trim().replace(/\s+/g, ' ').slice(0, 80)
      const changed = await connection.query("UPDATE chatgpt.conversations SET title = CASE WHEN $3 AND NOT COALESCE((provider_state->>'custom_title')::BOOLEAN, FALSE) THEN $2 ELSE title END, updated_at = NOW() WHERE id = $1 RETURNING *", [id, title, history.length === 0])
      await connection.query('COMMIT')
      transactionOpen = false
      conversation = changed.rows[0]
      if (browserConnected) {
        response.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
        response.flushHeaders()
      }
      streamStarted = true
      emit('message', publicMessage(user.rows[0]))
      emit('message', publicMessage(assistant))
      heartbeat = setInterval(() => {
        if (browserConnected && !response.destroyed && !response.writableEnded && response.writableLength < 1024 * 1024) response.write(': keepalive\n\n')
      }, 15000)
      heartbeat.unref()
      timeout = setTimeout(() => controller.abort(), 15 * 60 * 1000)
      timeout.unref()
      await responses.run({
        token,
        model: conversation.model,
        input,
        signal: controller.signal,
        accountId: account.id,
        workspaceId: conversation.workspace_id,
        filesEnabled,
        contextMode: providerState.mode,
        previousResponseId: providerState.previous_response_id,
        instructions: providerState.instructions,
        tools: providerState.tools,
        onDelta: async delta => {
          partial += delta
          emit('delta', { id: assistant.id, delta })
          await persistPartial(false)
        },
        onText: async (text, length) => {
          partial = partial.slice(0, partial.length - length) + text
          emit('message', { ...publicMessage(assistant), content: partial, tool_activity: raw?.tool_activity || [] })
        },
        onState: async state => {
          raw = state.raw
          usage = state.usage
          terminalStatus = state.status
          await persistPartial(true)
        },
        onTool: async activity => { emit('tool', { id: assistant.id, activity }) }
      })
      await finalize('completed')
      emit('done', { conversation: publicConversation(conversation), message: publicMessage(assistant) })
    } catch (error) {
      if (transactionOpen && connection) {
        await connection.query('ROLLBACK').catch(() => {})
        transactionOpen = false
      }
      if (!streamStarted) throw error
      logUnexpectedError(error, { boundary: 'stream', action: 'send message', route: '/conversations/:id/messages' })
      if (error.providerStatus !== undefined || error.providerResponse) raw = { ...raw, body: error.providerResponse ?? null, http_status: error.providerStatus ?? error.status, request_id: error.requestId, content_type: error.contentType }
      const reason = controller.signal.aborted ? 'The response was interrupted.' : publicError(error)
      const toolGuidance = !controller.signal.aborted && error.code === 'server_is_overloaded' && raw?.tool_activity?.length ? ' Review tool activity and current files before retrying because file operations may already have completed.' : ''
      const message = `${reason}${partial.trim() ? ' The partial reply was saved.' : ''}${toolGuidance}`
      if (error.providerResponse && !controller.signal.aborted && terminalStatus === 'interrupted') terminalStatus = 'failed'
      if (terminalStatus === 'completed') terminalStatus = 'interrupted'
      try {
        await finalize(terminalStatus, message)
        emit('message', publicMessage(assistant))
        emit('error', { message, ...(error.code ? { code: error.code } : {}) })
      } catch {
        await connection?.query('ROLLBACK').catch(() => {})
        transactionOpen = false
        // Last committed chunks survive. Startup repairs any remaining streaming status.
        emit('error', { message: 'The database could not save the final reply. Previously saved content is retained.', code: 'transcript_save_failed' })
        console.error('ChatGPT transcript persistence failed')
      }
    } finally {
      clearInterval(heartbeat)
      clearTimeout(timeout)
      untrack?.()
      let releaseError
      if (locked) await connection.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [`chatgpt.turn.${id}`]).catch(error => { releaseError = error })
      connection?.release(releaseError)
      response.off('close', disconnected)
      response.off('error', disconnected)
      if (streamStarted && browserConnected && !response.writableEnded) response.end()
      active.delete(id)
      finish()
    }
  }
  const stop = async () => {
    stopping = true
    for (const value of active.values()) value.controller.abort()
    await Promise.all([...active.values()].map(value => value.settled))
  }
  return { send, stop }
}
