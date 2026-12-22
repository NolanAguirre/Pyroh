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
      const status = `HTTP ${response.statusCode}`
      const hint = response.statusCode === 404
        ? ' MCP route is unavailable. Restart the affected harness-mcp service through its existing bounce target and check HARNESS_MCP_URL.' : ''
      let result
      try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
      catch {
        // HTML 404 bodies can contain the credential-bearing request path.
        return reject(new Error(`Could not discover ${server.name} tools: ${status}, non-JSON response.${hint}`))
      }
      if (response.statusCode !== 200 || result?.error) {
        const detail = result?.error?.message || (typeof result?.error === 'string' ? result.error : 'Discovery request failed')
        return reject(new Error(`Could not discover ${server.name} tools: ${status}, ${detail}.${hint}`))
      }
      if (result?.jsonrpc !== '2.0' || result.id !== 1 || !Array.isArray(result.result?.tools)) {
        return reject(new Error(`Invalid ${server.name} discovery response: ${status}, expected a JSON-RPC tools/list result`))
      }
      resolve(result.result.tools)
    })
  })
  const timeout = setTimeout(() => request.destroy(new Error(`Timed out discovering ${server.name} tools`)), 30000)
  request.on('close', () => clearTimeout(timeout))
  request.on('error', reject)
  request.end(body)
})

const discoverHarnessTools = async servers => Object.fromEntries(await Promise.all((servers || [])
  .filter(server => ['harness_agents', 'harness_mcp', 'vision', 'diagrams'].includes(server.name))
  .map(async server => [server.name, await discover(server)])))

module.exports = { discoverHarnessTools }
