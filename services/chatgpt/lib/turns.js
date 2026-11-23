import { randomUUID } from 'node:crypto'
import { failure, publicError } from './errors.js'
import { publicConversation, publicMessage } from './conversations.js'

export const createTurns = (pool, conversations, oauth, provider) => {
  const active = new Map()
  let stopping = false

  const send = async (request, response, account, id, content) => {
    if (stopping) throw failure(503, 'The service is stopping')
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
      transactionOpen = true
      await connection.query('BEGIN')
      const saved = await connection.query('UPDATE chatgpt.messages SET content = $2, status = $3, error = $4, provider_response = $5, usage = $6, updated_at = NOW() WHERE id = $1 RETURNING *', [assistant.id, partial, status, error || null, raw, usage])
      const changed = await connection.query('UPDATE chatgpt.conversations SET updated_at = NOW() WHERE id = $1 RETURNING *', [id])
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
      if (controller.signal.aborted) throw failure(401, 'This account was signed out')
      transactionOpen = true
      await connection.query('BEGIN')
      const user = await connection.query("INSERT INTO chatgpt.messages (id, conversation_id, role, status, content) VALUES ($1, $2, 'user', 'completed', $3) RETURNING *", [randomUUID(), id, content])
      const placeholder = await connection.query("INSERT INTO chatgpt.messages (id, conversation_id, role, status) VALUES ($1, $2, 'assistant', 'streaming') RETURNING *", [randomUUID(), id])
      assistant = placeholder.rows[0]
      const title = history.length ? conversation.title : content.trim().replace(/\s+/g, ' ').slice(0, 80)
      const changed = await connection.query('UPDATE chatgpt.conversations SET title = $2, updated_at = NOW() WHERE id = $1 RETURNING *', [id, title])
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
      // Only completed replies become context. Partial and failed replies stay in the transcript.
      const input = history.filter(message => message.status === 'completed' && ['user', 'assistant', 'developer'].includes(message.role)).map(message => ({ role: message.role, content: message.content }))
      input.push({ role: 'user', content })
      const body = await provider.open(token, conversation.model, input, controller.signal)
      await provider.consume(body, async (type, event) => {
        if (type === 'response.output_text.delta' && typeof event.delta === 'string') {
          partial += event.delta
          emit('delta', { id: assistant.id, delta: event.delta })
          await persistPartial(false)
        }
        if (event.response) {
          raw = event.response
          usage = event.response.usage || usage
        }
        if (type === 'error') raw = event
        if (['response.completed', 'response.incomplete', 'response.failed'].includes(type) && event.response) {
          const finalText = (event.response.output || []).flatMap(item => item.type === 'message' ? item.content || [] : []).map(item => item.type === 'output_text' ? item.text || '' : item.type === 'refusal' ? item.refusal || '' : '').join('')
          if (finalText.startsWith(partial) && finalText.length > partial.length) emit('delta', { id: assistant.id, delta: finalText.slice(partial.length) })
          if (finalText || !partial) partial = finalText
        }
        if (type === 'response.completed') {
          if (event.response?.status !== 'completed') throw failure(502, 'OpenAI did not confirm a completed response', 'stream_interrupted')
          terminalStatus = 'completed'
          return true
        }
        if (type === 'response.incomplete') {
          terminalStatus = 'incomplete'
          throw failure(502, 'OpenAI returned an incomplete response. The partial reply was saved.', event.response?.incomplete_details?.reason || 'response_incomplete')
        }
        if (type === 'response.failed' || type === 'error') {
          terminalStatus = 'failed'
          throw failure(502, 'OpenAI could not complete this response. The partial reply was saved.', event.response?.error?.code || event.code || 'response_failed')
        }
        return false
      })
      await finalize('completed')
      emit('done', { conversation: publicConversation(conversation), message: publicMessage(assistant) })
    } catch (error) {
      if (transactionOpen && connection) {
        await connection.query('ROLLBACK').catch(() => {})
        transactionOpen = false
      }
      if (!streamStarted) throw error
      if (error.providerStatus !== undefined || error.providerResponse) raw = { body: error.providerResponse ?? raw, http_status: error.providerStatus ?? error.status, request_id: error.requestId, content_type: error.contentType }
      const message = controller.signal.aborted ? 'The response was interrupted. The partial reply was saved.' : publicError(error)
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
