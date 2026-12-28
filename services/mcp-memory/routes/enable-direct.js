const { isIPv4 } = require('net')
const { enableDirect, isDirectScope } = require('../lib/direct-grants')

const isLoopback = (address) => {
  if (address === '::1') return true
  const ipv4 = address?.replace(/^::ffff:/i, '')
  return isIPv4(ipv4) && ipv4.startsWith('127.')
}

const registerEnableDirect = (app) => {
  app.post('/internal/direct/:workspaceId/:sessionId/enable', async (req, res) => {
    if (!isLoopback(req.socket.remoteAddress) || req.get('Origin') || req.get('Forwarded') || req.get('X-Forwarded-For')) {
      res.status(403).json({ error: 'local Harness requests only' })
      return
    }
    if (!isDirectScope(req.params)) {
      res.status(400).json({ error: 'invalid workspace or session id' })
      return
    }
    if (req.get('Transfer-Encoding') || Number(req.get('Content-Length') || 0) !== 0) {
      res.status(400).json({ error: 'expected an empty request body' })
      return
    }
    await enableDirect(req.params)
    res.status(204).end()
  })
}

module.exports = registerEnableDirect
