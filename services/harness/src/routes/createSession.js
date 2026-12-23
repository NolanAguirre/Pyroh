const config = require('../config')
const Harness = require('../harness/Harness')
const { resolveSessionDefaults } = require('../store/sessionDefaults')

const createSession = (req, res) => {
  const body = req.body || {}
  if (!body.workspaceId) return res.status(400).json({ error: 'workspaceId is required' })
  try {
    const session = Harness.createSession({
      workspaceId: body.workspaceId,
      ...resolveSessionDefaults(body, config.writeDir, body.workspaceId),
    })
    res.status(201).json({ session })
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    res.status(message.includes('not found') ? 404 : 400).json({ error: message })
  }
}

module.exports = createSession
