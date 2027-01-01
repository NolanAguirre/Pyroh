const watcher = require('../harness/fileWatcher')
const { invalid, object } = require('../registry/mcpValidation')

const trustedRequest = req => {
  if (req.get('X-Harness-File-Watcher') !== '1') return false
  const site = req.get('Sec-Fetch-Site')
  if (site !== undefined && site !== 'same-origin') return false
  const origin = req.get('Origin')
  if (origin === undefined) return true
  const protocol = req.get('X-Forwarded-Proto') || req.protocol
  if (!['http', 'https'].includes(protocol)) return false
  try {
    const source = new URL(origin)
    const target = new URL(protocol + '://' + req.get('Host'))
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
  const result = operation === 'health' ? await watcher.health() : await watcher.call(operation, args)
  return res.status(req.method === 'POST' ? 201 : 200).json(result)
}

module.exports = { protect, route }
