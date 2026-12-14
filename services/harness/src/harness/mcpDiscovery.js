const http = require('node:http')
const https = require('node:https')

// Discover definitions from the service that owns them using this run's URL.
// Never reuse another run's credential or a saved provider snapshot for discovery.
const discover = server => new Promise((resolve, reject) => {
  const endpoint = new URL(server.url)
  if (!['http:', 'https:'].includes(endpoint.protocol)) return reject(new Error('Harness MCP URL must use HTTP or HTTPS'))
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  const transport = endpoint.protocol === 'https:' ? https : http
  const request = transport.request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'content-length': Buffer.byteLength(body) },
  }, response => {
    const chunks = []
    response.on('data', chunk => chunks.push(chunk))
    response.on('error', reject)
    response.on('end', () => {
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (response.statusCode !== 200 || result.error || !Array.isArray(result.result?.tools)) {
          return reject(new Error(`Could not discover ${server.name} tools: ${result.error?.message || result.error || response.statusCode}`))
        }
        resolve(result.result.tools)
      } catch { reject(new Error(`Invalid ${server.name} discovery response`)) }
    })
  })
  const timeout = setTimeout(() => request.destroy(new Error(`Timed out discovering ${server.name} tools`)), 30000)
  request.on('close', () => clearTimeout(timeout))
  request.on('error', reject)
  request.end(body)
})

const discoverHarnessTools = async servers => Object.fromEntries(await Promise.all((servers || [])
  .filter(server => ['harness_agents', 'harness_mcp', 'vision'].includes(server.name))
  .map(async server => [server.name, await discover(server)])))

module.exports = { discoverHarnessTools }
