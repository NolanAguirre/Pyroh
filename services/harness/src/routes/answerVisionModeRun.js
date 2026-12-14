const visionMode = require('../visionMode')

const answerVisionModeRun = (req, res) => {
  const run = visionMode.answer(req.params.id, req.body)
  res.status(202).json({ run })
}

module.exports = answerVisionModeRun
