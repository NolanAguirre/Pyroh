const visionMode = require('../visionMode')

const retryVisionModeRun = (req, res) => {
  const run = visionMode.retry(req.params.id, req.body)
  res.status(202).json({ run })
}

module.exports = retryVisionModeRun
