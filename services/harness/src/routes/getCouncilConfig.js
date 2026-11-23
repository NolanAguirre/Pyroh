const store = require('../store/councilStore')

const getCouncilConfig = (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ config: store.readConfig() })
}

module.exports = getCouncilConfig
