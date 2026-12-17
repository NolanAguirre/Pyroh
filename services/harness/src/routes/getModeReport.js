const Harness = require('../harness/Harness')
const { getModeReport } = require('../analytics/modeReport')

module.exports = async (req, res) => {
  res.set('Cache-Control', 'no-store')
  const { id, mode, groupId } = req.params
  if (!/^w_[a-zA-Z0-9]{1,126}$/.test(id)) return res.status(400).json({ error: 'invalid_workspace' })
  try {
    const workspace = await Harness.getWorkspace(id)
    if (!workspace || workspace.deleted || workspace.id !== id) return res.status(404).json({ error: 'workspace_not_found' })
    const report = await getModeReport(workspace, mode, groupId)
    return res.json({ report })
  } catch (error) {
    const status = [400, 403, 404, 409].includes(error?.status) ? error.status : 500
    const codes = { 400: 'invalid_report', 403: 'report_denied', 404: 'report_missing', 409: 'report_incompatible' }
    return res.status(status).json({ error: codes[status] || 'report_failed' })
  }
}
