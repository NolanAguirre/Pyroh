const visionMode = require('../visionMode')

const resumeVisionModeRun = (req, res) => {
  const run = visionMode.resume(req.params.id, req.body)
  res.status(202).json({ run })
}

module.exports = resumeVisionModeRun
