const visionMode = require('../visionMode')

const startVisionModeRun = (req, res) => {
  const run = visionMode.start(req.body)
  res.set('Location', `/api/vision-mode/runs/${run.id}`).status(run.status === 'running' ? 202 : 200).json({ run })
}

module.exports = startVisionModeRun
