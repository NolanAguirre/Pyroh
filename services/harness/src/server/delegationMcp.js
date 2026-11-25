const express = require('express')
const delegation = require('../harness/delegation')
const { availableTools, callTool } = require('../harness/mcpTools')

const router = express.Router()
router.use('/:token', (req, res, next) => {
  try {
    req.delegation = delegation.authenticate(req.params.token)
    next()
  }
  catch (err) { res.status(403).json({ error: err.message }) }
})
router.get('/:token', (_req, res) => res.status(405).end())
router.delete('/:token', (_req, res) => res.status(405).end())
router.post('/:token', async (req, res) => {
  const message = req.body
  if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return res.status(400).json({ jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid request' } })
  }
  if (message.id == null) return res.status(202).end()
  const reply = (result) => res.json({ jsonrpc: '2.0', id: message.id, result })
  if (message.method === 'initialize') {
    const versions = ['2025-06-18', '2025-03-26', '2024-11-05']
    return reply({ protocolVersion: versions.includes(message.params?.protocolVersion) ? message.params.protocolVersion : versions[0],
      capabilities: { tools: {} }, serverInfo: { name: 'harness-agents', version: '1.0.0' } })
  }
  if (message.method === 'ping') return reply({})
  if (message.method === 'tools/list') return reply({ tools: availableTools(req.delegation) })
  if (message.method !== 'tools/call') return res.json({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
  try {
    const { name, arguments: args = {} } = message.params || {}
    return reply(await callTool(req.delegation, name, args))
  } catch (err) {
    return reply({ isError: true, content: [{ type: 'text', text: err.message }] })
  }
})
module.exports = router
