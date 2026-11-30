const express = require('express')
const { createDevIds } = require('../lib/devIds')
const { createDevIdMcp } = require('../lib/devIdMcp')

const jsonParser = express.json({ limit: '1mb' })
const parseError = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }
const isRouteId = value => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)
const mcp = createDevIdMcp(createDevIds())

module.exports = (req, res, next) => {
  const { workspaceId, sessionId } = req.params
  if (!isRouteId(workspaceId) || (sessionId !== undefined && !isRouteId(sessionId))) {
    return res.status(400).json({ error: 'invalid workspace or session id' })
  }
  if (req.method !== 'POST') return res.set('Allow', 'POST').status(405).json({ error: 'only POST is supported' })
  return jsonParser(req, res, async err => {
    if (err?.type === 'entity.parse.failed') return res.status(400).json(parseError)
    if (err?.type === 'entity.too.large' || err?.status === 413) return res.status(413).json({ error: 'request body too large' })
    if (err) return next(err)
    if (req.body === undefined) return res.status(400).json(parseError)
    try {
      const context = { workspaceId, sessionId: sessionId || null }
      const payload = req.body
      const messages = Array.isArray(payload) ? payload : [payload]
      const responses = (await Promise.all(messages.map(message => mcp.handleMessage(message, context)))).filter(Boolean)
      if (!responses.length) return res.status(202).end()
      return res.json(Array.isArray(payload) ? responses : responses[0])
    } catch (error) { next(error) }
  })
}
