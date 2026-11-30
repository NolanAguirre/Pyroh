const http = require('node:http')
const https = require('node:https')
const config = require('./config')

const createBackend = () => {
  const endpoint = new URL(`${config.harnessUrl}/api/internal/workspace-operation`)
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('HARNESS_URL must use HTTP or HTTPS')
  const transport = endpoint.protocol === 'https:' ? https : http
  // Use Node HTTP directly: fetch blocks Harness's default port 6000.
  const request = (token, operation, args) => new Promise((resolve, reject) => {
    const body = JSON.stringify({ operation, arguments: args })
    const req = transport.request(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, res => {
      const chunks = []
      let size = 0
      res.on('data', chunk => {
        size += chunk.length
        if (size > 1024 * 1024) res.destroy(new Error('Harness response is too large'))
        else chunks.push(chunk)
      })
      res.on('error', reject)
      res.on('end', () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(Object.assign(new Error(result.error || 'Harness operation failed'), { status: res.statusCode }))
          } else resolve(result)
        } catch { reject(new Error('Invalid Harness response')) }
      })
    })
    const timeout = setTimeout(() => req.destroy(new Error('Harness request timed out. Retry with the same retryKey and arguments.')), 30000)
    req.on('close', () => clearTimeout(timeout))
    req.on('error', reject)
    req.end(body)
  })
  return { request }
}

module.exports = { createBackend }
