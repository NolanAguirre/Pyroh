const watcher = require('../harness/fileWatcher')
const { invalid, object } = require('../registry/mcpValidation')

const loopback = address => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address)
const localHost = host => /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)

const localIngress = req => {
  // Check the actual connection first, even when Express trusts a proxy.
  const { remoteAddress, server } = req.socket
  const unix = remoteAddress === undefined && typeof server?.address() === 'string'
  if (!unix && !loopback(remoteAddress)) return false

  // Each nginx hop appends its socket peer. SSH/SSM forwards stay on loopback.
  // A supplied prefix can only disqualify a request, never authorize one.
  const forwarded = req.get('X-Forwarded-For')
  const real = req.get('X-Real-IP')
  if (req.get('Forwarded') !== undefined) return false
  if (real !== undefined && (!loopback(real) || forwarded === undefined)) return false
  if (forwarded !== undefined && !forwarded.split(',').every(ip => loopback(ip.trim()))) return false
  if (req.get('X-Forwarded-Proto') !== undefined && forwarded === undefined) return false

  // Do not accept a foreign DNS name that resolves back to loopback.
  const original = req.get('X-Forwarded-Host')
  return localHost(req.get('Host')) && (original === undefined || forwarded !== undefined && localHost(original))
}

const trustedRequest = req => {
  if (!localIngress(req)) return false
  if (req.get('X-Harness-File-Watcher') !== '1') return false
  const site = req.get('Sec-Fetch-Site')
  if (site !== undefined && site !== 'same-origin') return false
  const origin = req.get('Origin')
  if (origin === undefined) return true
  const protocol = req.get('X-Forwarded-Proto') || req.protocol
  if (!['http', 'https'].includes(protocol)) return false
  try {
    const source = new URL(origin)
    const target = new URL(protocol + '://' + (req.get('X-Forwarded-Host') || req.get('Host')))
    // Both nginx hops preserve the gateway hostname but $host strips its port.
    return source.origin === origin && source.protocol === target.protocol &&
      source.hostname === target.hostname && (source.port === target.port ||
        (!target.port && (site === 'same-origin' || req.get('X-Forwarded-Proto') && source.port === '6060')))
  } catch {
    return false
  }
}

const protect = (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  if (!trustedRequest(req)) throw invalid('Untrusted file watcher request', 403)
  if (req.method === 'HEAD') throw invalid('Unsupported file watcher method', 405)
  next()
}

const route = operation => async (req, res) => {
  const withBody = ['POST', 'PATCH'].includes(req.method)
  const args = Object.create(null)
  if (withBody) {
    if (!req.is('application/json')) throw invalid('Expected a JSON body', 415)
    Object.assign(args, object(req.body, 'watch'))
  } else if (req.body !== undefined || req.get('Transfer-Encoding') || Number(req.get('Content-Length') || 0)) {
    throw invalid('Unexpected file watcher request body')
  }
  const search = req.url.indexOf('?')
  if (search >= 0) {
    for (const [key, value] of new URLSearchParams(req.url.slice(search + 1))) {
      if (!['file_watcher_list', 'file_watcher_grep'].includes(operation) || Object.hasOwn(args, key)) {
        throw invalid('Unexpected file watcher query parameter')
      }
      args[key] = ['limit', 'offset'].includes(key) && /^\d+$/.test(value) ? Number(value) : value
    }
  }
  if (Object.hasOwn(args, 'id')) throw invalid('Watch ID belongs in the request path')
  if (req.params.id) args.id = req.params.id
  const ifMatch = req.get('If-Match')
  const conditional = ['file_watcher_update', 'file_watcher_delete', 'file_watcher_grep'].includes(operation)
  const options = conditional && ifMatch !== undefined ? { headers: { 'If-Match': ifMatch } } : undefined
  const result = operation === 'health' ? await watcher.health() : await watcher.call(operation, args, options)
  return res.status(req.method === 'POST' ? 201 : 200).json(result)
}

module.exports = { protect, route }
