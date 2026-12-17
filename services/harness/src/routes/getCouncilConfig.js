const council = require('../council')

const getCouncilConfig = (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ config: council.readConfig() })
}

module.exports = getCouncilConfig
