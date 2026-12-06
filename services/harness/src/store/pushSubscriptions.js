const crypto = require('crypto')

const badRequest = message => Object.assign(new Error(message), { status: 400 })
const endpointId = endpoint => crypto.createHash('sha256').update(endpoint).digest('hex')

const validateEndpoint = endpoint => {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) throw badRequest('Invalid push endpoint')
  let url
  try { url = new URL(endpoint) } catch { throw badRequest('Invalid push endpoint') }
  // These are provider-owned push hosts, never arbitrary user destinations.
  // web-push does not follow HTTP redirects. Validate again before every send.
  const known = url.hostname === 'fcm.googleapis.com' ||
    url.hostname === 'updates.push.services.mozilla.com' ||
    /^[a-z0-9-]+\.push\.apple\.com$/.test(url.hostname)
  if (!known || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
    throw badRequest('Unsupported push service. Use Chrome, Firefox, Edge, or Safari.')
  }
  if (url.pathname === '/') throw badRequest('Invalid push endpoint')
  return url.href
}

const decodeKey = (value, length) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(value) || value.length > 128) {
    throw badRequest('Invalid push encryption key')
  }
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length !== length) throw badRequest('Invalid push encryption key')
  return bytes
}

const validateSubscription = value => {
  const endpoint = validateEndpoint(value?.endpoint)
  const p256dh = decodeKey(value?.keys?.p256dh, 65)
  const auth = decodeKey(value?.keys?.auth, 16)
  try { crypto.ECDH.convertKey(p256dh, 'prime256v1') }
  catch { throw badRequest('Invalid push encryption key') }
  const expirationTime = value.expirationTime ?? null
  if (expirationTime !== null && (!Number.isFinite(expirationTime) || expirationTime <= Date.now())) {
    throw badRequest('Push subscription has expired. Enable notifications again.')
  }
  return { endpoint, expirationTime, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } }
}

const requireBrowserRequest = req => {
  const site = req.get('Sec-Fetch-Site')
  if (site && site !== 'same-origin' && site !== 'none') {
    throw Object.assign(new Error('Use the Harness settings on this server'), { status: 403 })
  }
  // Keep these routes inside the existing API access boundary and reject
  // cross-origin form posts, including browsers without Fetch Metadata.
  if (!req.is('application/json')) throw Object.assign(new Error('application/json is required'), { status: 415 })
  const origin = req.get('Origin')
  if (origin) {
    let host
    try { host = new URL(origin).hostname } catch { throw badRequest('Invalid origin') }
    if (host !== req.hostname) throw Object.assign(new Error('Cross-origin push settings are not allowed'), { status: 403 })
  }
}

module.exports = { endpointId, validateEndpoint, validateSubscription, requireBrowserRequest }
