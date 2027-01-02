const http = require('node:http')
const path = require('node:path')
const { invalid } = require('../registry/mcpValidation')
const { validateOperation } = require('./operationValidation')

const FILE_WATCHER_SOCKET = process.env.FILE_WATCHER_SOCKET
const FILE_WATCHER_DATA_DIR = process.env.FILE_WATCHER_DATA_DIR
const dataDir = FILE_WATCHER_DATA_DIR || path.resolve(__dirname, '../../../../.harness-data/file-watcher')
const socketPath = FILE_WATCHER_SOCKET || path.join(dataDir, 'api.sock')

const request = (method, route, body, signal, extraHeaders) => new Promise((resolve, reject) => {
  if (!path.isAbsolute(socketPath)) throw invalid('File watcher socket must be absolute', 503)
  const payload = body && JSON.stringify(body)
  const headers = { ...extraHeaders }
  if (payload) {
    headers['Content-Type'] = 'application/json'
    headers['Content-Length'] = Buffer.byteLength(payload)
  }
  const timeout = AbortSignal.timeout(15000)
  const failed = () => reject(timeout.aborted ? invalid('File watcher timed out', 504) : invalid('File watcher unavailable', 503))
  const client = http.request({
    socketPath, method, path: route, headers, agent: false,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }, response => {
    const chunks = []
    let size = 0
    response.on('error', failed)
    response.on('data', chunk => {
      size += chunk.length
      if (size > 16 * 1024 * 1024) {
        reject(invalid('File watcher response too large. Reduce the page size.', 502))
        response.destroy()
        return
      }
      chunks.push(chunk)
    })
    response.on('end', () => {
      const status = response.statusCode
      let result
      try { result = JSON.parse(Buffer.concat(chunks).toString()) } catch {}
      if (status >= 400 && status <= 599) {
        return reject(invalid(typeof result?.error === 'string' ? result.error : 'File watcher request failed', status))
      }
      if (status < 200 || status >= 300 || !result || typeof result !== 'object' || Array.isArray(result)) {
        return reject(invalid('Invalid file watcher response', 502))
      }
      resolve(result)
    })
  })
  client.on('error', failed)
  client.end(payload)
})

const query = args => {
  const params = new URLSearchParams(args)
  return params.size ? '?' + params : ''
}

const call = (operation, args, options = {}) => {
  validateOperation(operation, args)
  const { signal, headers } = options instanceof AbortSignal ? { signal: options } : options
  const { id, ...data } = args
  switch (operation) {
    case 'file_watcher_list': return request('GET', '/watches' + query(data), null, signal)
    case 'file_watcher_create': return request('POST', '/watches', data, signal)
    case 'file_watcher_get': return request('GET', '/watches/' + id, null, signal)
    case 'file_watcher_update': return request('PATCH', '/watches/' + id, data, signal, headers)
    case 'file_watcher_delete': return request('DELETE', '/watches/' + id, null, signal, headers)
    case 'file_watcher_grep': return request('GET', '/watches/' + id + '/grep' + query(data), null, signal, headers)
    default: throw invalid('Unknown file watcher operation')
  }
}

module.exports = { call, health: () => request('GET', '/health') }
