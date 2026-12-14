const visionMode = require('../visionMode')

const stopVisionModeRun = (req, res) => {
  const run = visionMode.stop(req.params.id)
  res.status(run.status === 'running' ? 202 : 200).json({ run })
}

module.exports = stopVisionModeRun
