export const failure = (status, message, code) => Object.assign(new Error(message), { status, code, safe: true })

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
  console.error('ChatGPT unexpected error', { ...context, name, stack })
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
