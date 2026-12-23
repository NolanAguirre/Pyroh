const config = require('../config')
const Harness = require('../harness/Harness')
const { resolveSessionDefaults } = require('../store/sessionDefaults')

const createWorkspaceSession = (req, res) => {
  try {
    const session = Harness.createSession({
      workspaceId: req.params.id,
      ...resolveSessionDefaults(req.body || {}, config.writeDir, req.params.id),
    })
    res.status(201).json({ session })
  } catch (err) {
    const message = err && err.message ? err.message : String(err)
    res.status(message.includes('not found') ? 404 : 400).json({ error: message })
  }
}

module.exports = createWorkspaceSession
