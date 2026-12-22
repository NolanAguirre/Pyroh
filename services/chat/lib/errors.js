export const failure = (status, message, code) => Object.assign(new Error(message), { status, code, safe: true })

export const providerFailure = (value, status = 502, message = 'OpenAI could not complete this response.', provider = 'OpenAI') => {
  const sources = [value?.response?.error, value?.error, value]
  const code = sources.map(source => source?.code).find(item => typeof item === 'string' && item) || 'response_failed'
  if (code !== 'server_is_overloaded') return failure(status, message, code)
  const delays = sources.flatMap(source => {
    const headers = source?.headers
    const milliseconds = headers?.['retry-after-ms']
    const seconds = headers?.['retry-after']
    const numeric = item => (typeof item === 'number' || (typeof item === 'string' && /^\d+(?:\.\d+)?$/.test(item.trim()))) ? Number(item) : NaN
    const secondsValue = numeric(seconds)
    const dateValue = typeof seconds === 'string' && !Number.isFinite(secondsValue) ? Date.parse(seconds) : NaN
    return [numeric(milliseconds) / 1000, Number.isFinite(secondsValue) ? secondsValue : (dateValue - Date.now()) / 1000]
  }).filter(delay => Number.isFinite(delay) && delay > 0)
  const seconds = delays.length ? Math.ceil(Math.max(...delays)) : null
  const guidance = seconds ? `Wait at least ${seconds} seconds before trying again.` : 'Please try again later.'
  return failure(status, `${provider} is currently overloaded. ${guidance}`, code)
}

export const publicError = error => error?.safe ? error.message : 'The service could not complete this request'

export const logUnexpectedError = (error, context) => {
  if (error?.safe) return
  const root = new URL('../', import.meta.url)
  const name = /^(Error|TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|AggregateError|AbortError|DatabaseError)$/.test(error?.name) ? error.name : 'Error'
  // Keep source locations only: messages, frame labels, and custom properties can contain request data.
  const stack = typeof error?.stack === 'string' ? error.stack.split('\n').slice(1).flatMap(line => {
    const location = line.match(/^\s+at (?:.* \()?((?:file:\/\/\/|\/|node:)[A-Za-z0-9_./:@-]+:\d+:\d+)\)?$/)?.[1]
    if (location?.startsWith(root.href)) return [location.slice(root.href.length)]
    if (location?.startsWith(root.pathname)) return [location.slice(root.pathname.length)]
    if (location?.startsWith('node:')) return [location]
    return []
  }) : []
  console.error('Chat unexpected error', { ...context, name, stack })
}

export const route = handler => async (request, response, next) => {
  try {
    await handler(request, response)
  } catch (error) {
    next(error)
  }
}

export const requireUuid = value => {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw failure(400, 'A valid identifier is required')
  }
  return value
}

export const createSerial = () => {
  const pending = new Map()
  const run = async (key, operation) => {
    const previous = pending.get(key) || Promise.resolve()
    const current = previous.catch(() => {}).then(operation)
    pending.set(key, current)
    try {
      return await current
    } finally {
      if (pending.get(key) === current) pending.delete(key)
    }
  }
  return { run }
}
