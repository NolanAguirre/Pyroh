const { load } = require('../distributed/flag')

module.exports = (req, res) => {
  const controls = load('controls')
  if (!controls) return res.status(503).json({ error: 'distributed_disabled' })
  res.set('Cache-Control', 'no-store')
  if (req.get('transfer-encoding') || Number(req.get('content-length')) > 0) {
    return res.status(400).json({ error: 'unexpected_body' })
  }
  try {
    return res.json({ pendingQuestions: controls.list(req.params.sessionId) })
  } catch (error) {
    if (['invalid_contract', 'unknown_child'].includes(error.code)) return res.status(400).json({ error: error.code })
    throw error
  }
}
