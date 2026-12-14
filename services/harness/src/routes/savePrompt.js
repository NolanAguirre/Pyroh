const Harness = require('../harness/Harness')
const prompts = require('../prompts')

const savePrompt = async (req, res) => {
  try {
    const selected = {}
    for (const name of ['provider', 'model', 'mode', 'workspaceId']) {
      const value = req.query[name]
      if (value === undefined) continue
      if (typeof value !== 'string' || !value.trim()) {
        return res.status(400).json({ error: `${name} must be a non-empty string` })
      }
      selected[name] = value
    }
    const { provider, model, mode, workspaceId } = selected
    const workspace = workspaceId ? await Harness.getWorkspace(workspaceId) : null
    if (workspaceId && !workspace) return res.status(404).json({ error: 'workspace not found' })
    const { template, messageTypes, includeOnce, triggerConditions, includeOncePerReference } = req.body || {}
    const prompt = prompts.setOverride(req.params.id, template, provider, { model, mode, workspace },
      messageTypes, includeOnce, triggerConditions, includeOncePerReference)
    return res.json({ prompt })
  } catch (error) {
    return res.status(error.status || 500).json({ error: error.message || String(error) })
  }
}

module.exports = savePrompt
