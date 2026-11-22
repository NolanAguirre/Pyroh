export const failure = (status, message, code) => Object.assign(new Error(message), { status, code, safe: true })

export const publicError = error => error?.safe ? error.message : 'The service could not complete this request'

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
