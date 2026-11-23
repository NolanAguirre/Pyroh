const council = require('../council')

const startCouncilRun = (req, res) => {
  const run = council.start(req.body)
  res.set('Location', `/api/council/runs/${run.id}`).status(run.status === 'running' ? 202 : 200).json({ run })
}

module.exports = startCouncilRun
