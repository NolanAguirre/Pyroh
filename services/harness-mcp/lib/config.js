const HOST = process.env.HOST
const PORT = process.env.PORT
const HARNESS_URL = process.env.HARNESS_URL
const HARNESS_DEVID_MCP_URL = process.env.HARNESS_DEVID_MCP_URL

const port = Number(PORT || 6020)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')

module.exports = {
  host: HOST || '127.0.0.1',
  port,
  harnessUrl: (HARNESS_URL || 'http://127.0.0.1:6000').replace(/\/+$/, ''),
  devIdUrl: (HARNESS_DEVID_MCP_URL || 'http://localhost:6009').trim().replace(/\/+$/, ''),
}
