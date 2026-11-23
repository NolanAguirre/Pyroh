const council = require('../council')

const getCouncilRun = (req, res) => {
  const run = council.get(req.params.id)
  if (!run) return res.status(404).json({ error: 'Council run not found' })
  res.set('Cache-Control', 'no-store').json({ run })
}

module.exports = getCouncilRun
