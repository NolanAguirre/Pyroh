const Harness = require('../harness/Harness')
const { setBundledPluginEnabled } = require('../registry/rules')

module.exports = async (req, res) => {
  const { id, name } = req.params
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) return res.status(400).json({ error: 'Invalid workspace ID' })
  try {
    const workspace = await Harness.getWorkspace(id)
    if (workspace?.id !== id || workspace.deleted) return res.status(404).json({ error: 'Workspace not found' })
    return res.json(setBundledPluginEnabled(workspace, name, req.body?.enabled))
  } catch (error) {
    return res.status(error.status || 400).json({ error: error.message })
  }
}
