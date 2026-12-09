// Reuse effective provider settings briefly without pinning a model indefinitely.
const createCachedMetadata = (read, ttl = 30000) => {
  let cached = null
  let expires = 0

  return async signal => {
    signal.throwIfAborted()
    if (Date.now() < expires) return cached
    const result = await read(signal)
    signal.throwIfAborted()
    cached = result
    expires = Date.now() + ttl
    return result
  }
}

module.exports = createCachedMetadata
