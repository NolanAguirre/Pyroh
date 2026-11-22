import { failure } from './errors.js'

const safeDiagnostic = value => typeof value === 'string' ? value.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 1000) : undefined

export const createProvider = (oauth, config) => {
  const providerError = async response => {
    const body = await response.json().catch(() => null)
    const code = typeof body?.error?.code === 'string' ? body.error.code : undefined
    const message = safeDiagnostic(body?.error?.message) || safeDiagnostic(body?.detail) || `OpenAI request failed (${response.status})`
    const error = failure(response.status >= 400 && response.status <= 599 ? response.status : 502, message, code)
    error.providerResponse = body
    error.requestId = response.headers.get('x-request-id')
    return error
  }
  const models = async account => {
    const token = await oauth.accessToken(account)
    let response
    try {
      response = await fetch(`${config.resource}/models`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30000),
        redirect: 'error'
      })
    } catch {
      throw failure(502, 'The ChatGPT model catalog is unavailable. Try again later.')
    }
    if (!response.ok) throw await providerError(response)
    const data = await response.json().catch(() => null)
    if (!Array.isArray(data?.models)) throw failure(502, 'OpenAI returned an invalid model catalog')
    return data.models.filter(model => model.visibility === 'list' && typeof model.slug === 'string').map(model => ({ id: model.slug, name: model.display_name || model.slug }))
  }
  const open = async (token, model, input, signal) => {
    let response
    try {
      response = await fetch(`${config.resource}/responses`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ model, input, store: false, stream: true }),
        signal,
        redirect: 'error'
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw failure(502, 'The ChatGPT response service is unavailable. Your message was saved.')
    }
    if (!response.ok) throw await providerError(response)
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) throw failure(502, 'OpenAI did not return a response stream')
    return response.body
  }
  const consume = async (body, onEvent) => {
    const reader = body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let eventName = ''
    let data = []
    let terminal = false
    const dispatch = async () => {
      if (!data.length) {
        eventName = ''
        return
      }
      const value = data.join('\n')
      data = []
      const name = eventName
      eventName = ''
      if (value === '[DONE]') return
      let event
      try {
        event = JSON.parse(value)
      } catch {
        throw failure(502, 'OpenAI returned an invalid stream event')
      }
      terminal = Boolean(await onEvent(event.type || name, event))
    }
    const line = async value => {
      if (!value) return dispatch()
      if (value.startsWith(':')) return
      const colon = value.indexOf(':')
      const field = colon < 0 ? value : value.slice(0, colon)
      const content = colon < 0 ? '' : value.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') eventName = content
      if (field === 'data') data.push(content)
    }
    const drain = async final => {
      while (!terminal) {
        const match = /[\r\n]/.exec(buffer)
        if (!match) break
        const index = match.index
        if (buffer[index] === '\r' && index === buffer.length - 1 && !final) break
        const size = buffer[index] === '\r' && buffer[index + 1] === '\n' ? 2 : 1
        const value = buffer.slice(0, index)
        buffer = buffer.slice(index + size)
        await line(value)
      }
      if (buffer.length > 16 * 1024 * 1024 || data.reduce((total, value) => total + value.length, 0) > 32 * 1024 * 1024) throw failure(502, 'OpenAI stream event exceeded the size limit')
      if (final && !terminal) {
        if (buffer) await line(buffer)
        buffer = ''
        await dispatch()
      }
    }
    try {
      while (!terminal) {
        const chunk = await reader.read()
        buffer += decoder.decode(chunk.value || new Uint8Array(), { stream: !chunk.done })
        await drain(chunk.done)
        if (chunk.done) break
      }
      if (!terminal) throw failure(502, 'The response stream ended before completion', 'stream_interrupted')
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  return { models, open, consume }
}
