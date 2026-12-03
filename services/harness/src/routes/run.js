const express = require('express')
const { prepare, generate, failure } = require('../agents/bareText')

const MAX_CONCURRENT = 4
const MAX_INPUT_BYTES = 256 * 1024
const MAX_MESSAGES = 128
const MAX_TOKENS = 16384
const MAX_TIMEOUT_SECONDS = 900

const validate = body => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure(400, 'Expected a JSON object')
  const allowed = ['provider', 'model', 'messages', 'text', 'max_new_tokens', 'timeout_seconds']
  if (Object.keys(body).some(key => !allowed.includes(key))) throw failure(400, 'Unknown request field')
  for (const key of ['provider', 'model']) {
    if (typeof body[key] !== 'string' || !body[key].trim() || body[key].length > 256) {
      throw failure(400, `${key} must be a nonempty string of at most 256 characters`)
    }
  }
  const hasText = Object.hasOwn(body, 'text')
  if (hasText === Object.hasOwn(body, 'messages')) throw failure(400, 'Provide exactly one of text or messages')
  if (hasText && typeof body.text !== 'string') throw failure(400, 'text must be a string')
  const messages = hasText ? [{ role: 'user', content: body.text }] : body.messages
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) {
    throw failure(400, `messages must contain between 1 and ${MAX_MESSAGES} entries`)
  }
  let bytes = 0
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message) ||
      !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || !message.content.trim() ||
      Object.keys(message).some(key => !['role', 'content'].includes(key))) {
      throw failure(400, 'Each message must contain a system, user, or assistant role and string content')
    }
    bytes += Buffer.byteLength(message.content)
  }
  if (bytes > MAX_INPUT_BYTES) throw failure(413, 'Input exceeds 256 KiB')
  const maxTokens = body.max_new_tokens === undefined ? 4096 : body.max_new_tokens
  if (!Number.isSafeInteger(maxTokens) || maxTokens <= 0 || maxTokens > MAX_TOKENS) {
    throw failure(400, `max_new_tokens must be a positive integer no greater than ${MAX_TOKENS}`)
  }
  const timeout = body.timeout_seconds === undefined ? 60 : body.timeout_seconds
  if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout > MAX_TIMEOUT_SECONDS) {
    throw failure(400, `timeout_seconds must be a positive number no greater than ${MAX_TIMEOUT_SECONDS}`)
  }
  return { ...body, provider: body.provider.trim(), model: body.model.trim(), messages,
    max_new_tokens: maxTokens, timeout_seconds: timeout }
}

const createRoute = () => {
  let active = 0

  const admit = (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!req.is('application/json')) return res.status(415).json({ error: 'Content-Type must be application/json' })
    if (active >= MAX_CONCURRENT) return res.status(429).json({ error: 'Text generation is at capacity' })
    active += 1
    const controller = new AbortController()
    const startedAt = Date.now()
    let running = false
    let released = false
    let timer = null
    const release = () => {
      if (released) return
      released = true
      clearTimeout(timer)
      req.removeListener('aborted', disconnect)
      res.removeListener('close', disconnect)
      active -= 1
    }
    const disconnect = () => {
      controller.abort(failure(499, 'Client disconnected'))
      if (!running) release()
    }
    const deadline = (milliseconds, status, message) => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        controller.abort(failure(status, message))
        if (!res.destroyed && !res.writableEnded) res.status(status).json({ error: message })
        if (!running) {
          release()
          req.destroy()
        }
      }, Math.max(1, milliseconds))
    }
    req.once('aborted', disconnect)
    res.once('close', disconnect)
    deadline(30000, 408, 'Request body timed out')
    res.locals.textRun = { controller, release, start: timeout => {
      controller.signal.throwIfAborted()
      running = true
      const remaining = timeout * 1000 - (Date.now() - startedAt)
      if (remaining <= 0) throw failure(504, 'Text generation timed out')
      deadline(remaining, 504, 'Text generation timed out')
    } }
    next()
  }

  const run = async (req, res) => {
    const context = res.locals.textRun
    try {
      const input = validate(req.body)
      const request = prepare(input)
      context.start(input.timeout_seconds)
      const text = await generate(request, context.controller)
      if (!res.destroyed && !res.writableEnded && !context.controller.signal.aborted) res.json({ text })
    } catch (err) {
      if (!res.destroyed && !res.writableEnded) res.status(err.status || 502).json({ error: err.message || 'Text generation failed' })
    } finally {
      context.release()
    }
  }

  const parseError = (err, _req, res, _next) => {
    res.locals.textRun?.release()
    if (!res.destroyed && !res.writableEnded) res.status(err.status || 400).json({ error: err.message || 'Invalid JSON body' })
  }

  return [admit, express.json({ limit: MAX_INPUT_BYTES, inflate: false }), run, parseError]
}

module.exports = createRoute()
