import { failure, providerFailure } from './errors.js'
import { integrationFor } from './integratedModels.js'

const JSON_LIMIT = 32 * 1024 * 1024
const LINE_LIMIT = 16 * 1024 * 1024
const SNIFF_LIMIT = 8192

const safeDiagnostic = value => {
  if (typeof value !== 'string') return undefined
  if (/<\/?[a-z!][^>]*>/i.test(value)) return '[redacted HTML]'
  return value
    .replace(/data:[^\s,]+;base64,[A-Za-z0-9+/=]+/gi, '[redacted attachment]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, '[redacted]')
    .replace(/\b(?:sk-[\w-]+|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, '[redacted]')
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/\b(?:[\w-]*(?:token|secret|password|credential)|authorization|api[_-]?key|cookie)\s*[=:]\s*(?:"[^"]*"|'[^']*'|[^\s&,}]+)/gi, '[redacted]')
    .slice(0, 1000)
}

const sanitizeBody = (value, depth = 0) => {
  if (depth > 6) return '[truncated]'
  if (typeof value === 'string') return safeDiagnostic(value)
  if (Array.isArray(value)) return value.slice(0, 50).map(item => sanitizeBody(item, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 50).map(([key, item]) => [safeDiagnostic(key), /authorization|cookie|password|secret|token|api.?key|credential|file_data|image_url/i.test(key) ? '[redacted]' : sanitizeBody(item, depth + 1)]))
  return value
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const hasProviderError = value => isObject(value) && (value.error != null || value.detail != null || value.type === 'error')
const metadata = response => ({
  providerStatus: response.status,
  requestId: safeDiagnostic(response.headers.get('x-request-id')) ?? null,
  contentType: safeDiagnostic(response.headers.get('content-type')) ?? null
})
const associate = (error, context) => Object.assign(error instanceof Error ? error : failure(502, 'The response was interrupted'), context)

const readErrorBody = async response => {
  if (!response.body) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let body = ''
  let size = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 1024 * 1024) return null
      body += decoder.decode(chunk.value, { stream: true })
    }
    return JSON.parse(body + decoder.decode())
  } catch {
    return null
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export const createProvider = (oauth, config) => {
  const contexts = new WeakMap()
  const modelCatalogs = new Map()
  const modelMetadata = (accountId, model) => modelCatalogs.get(accountId)?.get(model) || null
  const jsonError = (body, context) => {
    const sanitized = sanitizeBody(body)
    const message = safeDiagnostic(sanitized?.error?.message) || safeDiagnostic(sanitized?.error) || safeDiagnostic(sanitized?.detail) || safeDiagnostic(sanitized?.detail?.message) || `${context.provider || 'OpenAI'} request failed (${context.providerStatus})`
    return Object.assign(providerFailure(sanitized, context.providerStatus >= 400 && context.providerStatus <= 599 ? context.providerStatus : 502, message, context.provider), context, { providerResponse: sanitized })
  }
  const providerError = async (response, provider = 'OpenAI') => {
    const context = { ...metadata(response), provider }
    const body = await readErrorBody(response)
    if (hasProviderError(body)) return jsonError(body, context)
    return associate(failure(response.status >= 400 && response.status <= 599 ? response.status : 502, `${provider} request failed (HTTP ${response.status}, content-type: ${context.contentType || 'missing'})`), context)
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
    if (!Array.isArray(data?.models)) throw associate(failure(502, 'OpenAI returned an invalid model catalog'), metadata(response))
    const catalog = data.models.filter(model => model.visibility === 'list' && typeof model.slug === 'string').map(model => {
      const contextWindow = [model.context_window, model.context_window_tokens, model.max_context_tokens].find(value => Number.isSafeInteger(value) && value > 0) ?? null
      return { id: model.slug, name: model.display_name || model.slug, context_window: contextWindow }
    })
    modelCatalogs.set(account.id, new Map(catalog.map(model => [model.id, { model: model.id, contextWindow: model.context_window, source: 'catalog' }])))
    return catalog
  }
  const open = async (token, model, input, signal, options = {}) => {
    if (options.previous_response_id) throw failure(400, 'Continuation requires replaying the saved context', 'native_storage_unavailable')
    const integration = integrationFor(model)
    const provider = integration?.label ?? 'OpenAI'
    const resource = integration ? integration.resource(config) : config.resource
    const modelId = integration ? model.slice(integration.provider.length + 1) : model
    const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
    if (!integration) headers.Authorization = `Bearer ${token}`
    let response
    try {
      response = await fetch(`${resource}/responses`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...options, model: modelId, input, stream: true, store: false }),
        signal,
        redirect: 'error'
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw failure(502, `The ${provider} response service is unavailable. Your message was saved.`)
    }
    if (!response.ok) throw await providerError(response, provider)
    if (!response.body) throw associate(failure(502, `${provider} did not return a response stream`), metadata(response))
    contexts.set(response.body, { ...metadata(response), provider })
    return response.body
  }
  const consume = async (body, onEvent) => {
    const context = contexts.get(body) || {}
    const provider = context.provider || 'OpenAI'
    let reader
    const decoder = new TextDecoder()
    let buffer = ''
    let mode = 'sniff'
    let jsonSize = 0
    let eventName = ''
    let data = []
    let dataSize = 0
    let terminal = false
    const invalid = () => failure(502, `${provider} returned an invalid response (HTTP ${context.providerStatus ?? 'unknown'}, content-type: ${context.contentType || 'missing'})`)
    const deliver = async (type, event) => {
      try {
        terminal = await onEvent(type, event) === true
      } catch (error) {
        const associated = associate(error, context)
        const errorBody = type === 'error' ? event : type === 'response.failed' && hasProviderError(event.response) ? event.response : null
        if (errorBody) associated.providerResponse = sanitizeBody(errorBody)
        throw associated
      }
    }
    const dispatch = async () => {
      if (!data.length) {
        eventName = ''
        return
      }
      const value = data.join('\n')
      data = []
      dataSize = 0
      const name = eventName
      eventName = ''
      if (value === '[DONE]') return
      let event
      try {
        event = JSON.parse(value)
      } catch {
        throw failure(502, `${provider} returned an invalid stream event`)
      }
      if (!isObject(event)) throw failure(502, `${provider} returned an invalid stream event`)
      await deliver(event.type || name, event)
    }
    const line = async value => {
      if (!value) return dispatch()
      if (value.startsWith(':')) return
      const colon = value.indexOf(':')
      const field = colon < 0 ? value : value.slice(0, colon)
      const content = colon < 0 ? '' : value.slice(colon + 1).replace(/^ /, '')
      if (field === 'event') eventName = content
      if (field === 'data') {
        dataSize += content.length + 1
        if (dataSize > JSON_LIMIT || data.length >= 65536) throw failure(502, `${provider} stream event exceeded the size limit`)
        data.push(content)
      }
    }
    const drain = async final => {
      while (!terminal) {
        const match = /[\r\n]/.exec(buffer)
        if (!match) break
        const index = match.index
        if (index > LINE_LIMIT) throw failure(502, `${provider} stream event exceeded the size limit`)
        if (buffer[index] === '\r' && index === buffer.length - 1 && !final) break
        const size = buffer[index] === '\r' && buffer[index + 1] === '\n' ? 2 : 1
        const value = buffer.slice(0, index)
        buffer = buffer.slice(index + size)
        await line(value)
      }
      if (!terminal && buffer.length > LINE_LIMIT) throw failure(502, `${provider} stream event exceeded the size limit`)
      if (final && !terminal) {
        if (buffer) await line(buffer)
        buffer = ''
        await dispatch()
      }
    }
    const accept = async value => {
      buffer += value
      if (mode === 'sniff') {
        const prefix = buffer.slice(0, SNIFF_LIMIT)
        if (/^\s*[\[{]/.test(prefix)) mode = 'json'
        else if (/^\s*</.test(prefix)) throw invalid()
        else if (/(?:^|[\r\n])(?::|(?:data|event|id|retry)(?::|[\r\n]))/.test(prefix)) mode = 'sse'
        else if (buffer.length >= SNIFF_LIMIT) throw invalid()
        if (mode === 'json') jsonSize = buffer.length
      } else if (mode === 'json') jsonSize += value.length
      if (mode === 'json' && jsonSize > JSON_LIMIT) throw failure(502, `${provider} JSON response exceeded the size limit`)
      if (mode === 'sse') await drain(false)
    }
    try {
      reader = body.getReader()
      while (!terminal) {
        const chunk = await reader.read()
        if (chunk.done) {
          await accept(decoder.decode())
          if (mode === 'sse') await drain(true)
          else if (mode === 'json') {
            let response
            try {
              response = JSON.parse(buffer)
            } catch {
              throw invalid()
            }
            if (isObject(response) && response.object === 'response' && typeof response.status === 'string') {
              await deliver(`response.${response.status}`, { type: `response.${response.status}`, response })
              if (!['completed', 'incomplete', 'failed'].includes(response.status)) terminal = false
            } else if (hasProviderError(response)) throw jsonError(response, context)
            else throw invalid()
          } else throw invalid()
          break
        }
        let offset = 0
        while (offset < chunk.value.byteLength && !terminal) {
          await accept(decoder.decode(chunk.value.subarray(offset, offset + 16384), { stream: true }))
          offset += 16384
        }
      }
      if (!terminal) throw failure(502, 'The response stream ended before completion', 'stream_interrupted')
    } catch (error) {
      throw associate(error, context)
    } finally {
      if (reader) {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
      contexts.delete(body)
    }
  }
  return { models, modelMetadata, open, consume }
}
