const council = require('../council')

const retryCouncilRun = (req, res) => {
  const run = council.retry(req.params.id, req.body)
  res.status(202).json({ run })
}

module.exports = retryCouncilRun
