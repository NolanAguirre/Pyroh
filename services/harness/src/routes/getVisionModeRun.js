const visionMode = require('../visionMode')

const getVisionModeRun = (req, res) => {
  const run = visionMode.get(req.params.id)
  if (!run) return res.status(404).json({ error: 'Vision mode run not found' })
  res.set('Cache-Control', 'no-store').json({ run })
}

module.exports = getVisionModeRun
