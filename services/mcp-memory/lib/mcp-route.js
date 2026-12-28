const express = require('express')
const { handleMessage } = require('./mcp')

const jsonParser = express.json({ limit: '1mb' })
const parseError = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }

const respond = async (req, res) => {
  const payload = req.body
  if (payload === undefined) {
    res.status(400).json(parseError)
    return
  }
  const messages = Array.isArray(payload) ? payload : [payload]
  const responses = (await Promise.all(messages.map((message) => handleMessage(message, res.locals.context)))).filter(Boolean)
  if (!responses.length) {
    res.status(202).end()
    return
  }
  res.json(Array.isArray(payload) ? responses : responses[0])
}

const registerMcpRoute = (app, path, getContext) => {
  const route = app.route(path)
  route.all((req, res, next) => {
    const context = getContext(req.params)
    if (!context) {
      res.status(400).json({ error: 'invalid session id' })
      return
    }
    res.locals.context = context
    next()
  })
  route.post(jsonParser, respond)
  route.all((_req, res) => {
    res.set('Allow', 'POST')
    res.status(405).json({ error: 'only POST is supported' })
  })
}

module.exports = { registerMcpRoute, parseError }
