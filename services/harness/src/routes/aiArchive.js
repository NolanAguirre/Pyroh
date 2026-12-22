const { loadWorkspaceAsync, SYSTEM_WORKSPACE_ID } = require('../store/workspaceStore')
const { archiveWorkspace } = require('../harness/aiArchive')

const aiArchive = async (req, res) => {
  const { id } = req.params
  if (!/^w_[a-zA-Z0-9_-]+$/.test(id) || (await loadWorkspaceAsync(id))?.id !== id) {
    return res.status(404).json({ error: 'Workspace not found' })
  }
  if (id === SYSTEM_WORKSPACE_ID) {
    return res.status(400).json({ error: 'AI archive is unavailable in _system' })
  }
  res.json(await archiveWorkspace(id))
}

module.exports = aiArchive
