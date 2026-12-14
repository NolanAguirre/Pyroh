const http = require('node:http')
const https = require('node:https')
const config = require('./config')

const createBackend = () => {
  const base = new URL(config.harnessUrl)
  if (!['http:', 'https:'].includes(base.protocol)) throw new Error('HARNESS_URL must use HTTP or HTTPS')
  const transport = base.protocol === 'https:' ? https : http
  // Use Node HTTP directly: fetch blocks Harness's default port 6000.
  const request = (token, scope, operation, args) => new Promise((resolve, reject) => {
    if (!['agent', 'workspace', 'vision'].includes(scope)) return reject(new Error('Invalid operation scope'))
    const endpoint = new URL(`${config.harnessUrl}/api/internal/${scope}-operation`)
    const body = JSON.stringify({ operation, arguments: args })
    const req = transport.request(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, res => {
      const chunks = []
      // Child results and existing notes have no MCP response-size cap.
      res.on('data', chunk => chunks.push(chunk))
      res.on('error', reject)
      res.on('end', () => {
        let result
        try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
        catch {
          const hint = scope === 'vision' && res.statusCode === 404
            ? ' Vision operation route is unavailable. Restart the affected harness service through its existing bounce target and check HARNESS_URL.' : ''
          return reject(Object.assign(new Error(`Invalid Harness response: HTTP ${res.statusCode}, expected JSON.${hint}`), { status: 503 }))
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(Object.assign(new Error(result.error || 'Harness operation failed'), { status: res.statusCode }))
        }
        resolve(result)
      })
    })
    // Agent operations retain their domain deadlines. Multi-step Kanban calls
    // can exceed 30 seconds, and an outer cutoff can hide a completed write.
    const timeout = scope === 'workspace' || scope === 'vision' || operation === 'authenticate'
      ? setTimeout(() => req.destroy(new Error('Harness request timed out. The operation may have completed. Read current state before retrying writes, or reuse the same retryKey and arguments for retryable operations.')), 30000) : null
    req.on('close', () => { if (timeout) clearTimeout(timeout) })
    req.on('error', reject)
    req.end(body)
  })
  return { request }
}

module.exports = { createBackend }
