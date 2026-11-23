const council = require('../council')

const stopCouncilRun = (req, res) => {
  const run = council.stop(req.params.id)
  res.status(run.status === 'running' ? 202 : 200).json({ run })
}

module.exports = stopCouncilRun
