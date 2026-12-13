const config = require('./config')
const { apiError } = require('./errors')

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const onlyKeys = (value, keys, prefix = '') => {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw apiError(`Unsupported parameter: ${prefix}${key}`, `${prefix}${key}`, 'unsupported_parameter')
  }
}

const validateRequest = (body) => {
  if (!isObject(body)) throw apiError('The request body must be an object')
  onlyKeys(body, ['model', 'input', 'instructions', 'background', 'max_output_tokens', 'temperature', 'top_p', 'metadata',
    'stream', 'tools', 'tool_choice', 'parallel_tool_calls', 'previous_response_id', 'store', 'truncation', 'text', 'include'])
  if (body.model !== config.model) throw apiError(`model must be ${config.model}`, 'model', 'model_not_found', 404)
  if (body.background !== true) throw apiError('This service requires background: true', 'background', 'unsupported_value')
  const defaults = { stream: false, tool_choice: 'auto', parallel_tool_calls: true, previous_response_id: null, store: true, truncation: 'disabled' }
  for (const [key, value] of Object.entries(defaults)) {
    if (body[key] !== undefined && body[key] !== value) throw apiError(`Unsupported value for ${key}`, key, 'unsupported_value')
  }
  for (const key of ['tools', 'include']) {
    if (body[key] !== undefined && (!Array.isArray(body[key]) || body[key].length)) {
      throw apiError(`${key} must be an empty array`, key, 'unsupported_value')
    }
  }
  if (body.text !== undefined) {
    if (!isObject(body.text)) throw apiError('text must be an object', 'text')
    onlyKeys(body.text, ['format'], 'text.')
    if (body.text.format !== undefined && (!isObject(body.text.format) ||
      Object.keys(body.text.format).length !== 1 || body.text.format.type !== 'text')) {
      throw apiError('Only text.format.type: text is supported', 'text.format', 'unsupported_value')
    }
  }
  if (body.instructions !== undefined && body.instructions !== null && typeof body.instructions !== 'string') {
    throw apiError('instructions must be a string or null', 'instructions')
  }
  const state = { characters: (body.instructions || '').length }
  const readText = (value, param) => {
    if (typeof value !== 'string') throw apiError('Text content must be a string', param)
    state.characters += value.length
    return value
  }
  const readMessage = (message, index) => {
    const param = `input[${index}]`
    if (!isObject(message)) throw apiError('Each input item must be a text message', param)
    onlyKeys(message, ['type', 'role', 'content'], `${param}.`)
    if (message.type !== undefined && message.type !== 'message') throw apiError('Only message input items are supported', `${param}.type`)
    if (!['system', 'developer', 'user', 'assistant'].includes(message.role)) {
      throw apiError('role must be system, developer, user or assistant', `${param}.role`)
    }
    const content = typeof message.content === 'string'
      ? readText(message.content, `${param}.content`)
      : readParts(message.content, `${param}.content`, message.role)
    // Qwen's tokenizer uses system for both instruction roles.
    return { role: message.role === 'developer' ? 'system' : message.role, content }
  }
  const readParts = (parts, param, role) => {
    if (!Array.isArray(parts) || !parts.length || parts.length > 128) throw apiError('content must contain 1 to 128 text parts', param)
    return parts.map((part, index) => {
      if (!isObject(part)) throw apiError('Each content part must be an object', `${param}[${index}]`)
      onlyKeys(part, ['type', 'text', 'annotations'], `${param}[${index}].`)
      if (part.type !== 'input_text' && !(role === 'assistant' && part.type === 'output_text')) {
        throw apiError('Only text content is supported', `${param}[${index}].type`, 'unsupported_value')
      }
      if (part.annotations !== undefined && (!Array.isArray(part.annotations) || part.annotations.length || part.type !== 'output_text')) {
        throw apiError('Only empty output_text annotations are supported', `${param}[${index}].annotations`)
      }
      return readText(part.text, `${param}[${index}].text`)
    }).join('')
  }
  const messages = typeof body.input === 'string'
    ? [{ role: 'user', content: readText(body.input, 'input') }]
    : Array.isArray(body.input) && body.input.length > 0 && body.input.length <= 128
      ? body.input.map(readMessage)
      : null
  if (!messages) throw apiError('input must be a string or 1 to 128 text messages', 'input')
  if (state.characters > config.maxInputCharacters) throw apiError(`Input exceeds ${config.maxInputCharacters} characters`, 'input', 'input_too_large')
  if (body.instructions) messages.unshift({ role: 'system', content: body.instructions })
  const maxOutputTokens = body.max_output_tokens ?? config.defaultOutputTokens
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > config.maxOutputTokens) {
    throw apiError(`max_output_tokens must be an integer from 1 to ${config.maxOutputTokens}`, 'max_output_tokens')
  }
  const temperature = body.temperature ?? 1
  const topP = body.top_p ?? 1
  for (const [key, value, maximum, exclusive] of [['temperature', temperature, 2, false], ['top_p', topP, 1, true]]) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value > maximum || (exclusive ? value <= 0 : value < 0)) {
      throw apiError(`${key} must be ${exclusive ? 'greater than 0' : 'at least 0'} and at most ${maximum}`, key)
    }
  }
  const metadata = body.metadata ?? {}
  if (!isObject(metadata) || Object.keys(metadata).length > 16 || Object.entries(metadata).some(([key, value]) =>
    key.length > 64 || typeof value !== 'string' || value.length > 512)) {
    throw apiError('metadata allows 16 string values, with keys up to 64 and values up to 512 characters', 'metadata')
  }
  return { messages, instructions: body.instructions ?? null, maxOutputTokens, temperature, topP, metadata }
}

module.exports = { validateRequest }
