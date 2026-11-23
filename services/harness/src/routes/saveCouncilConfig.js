const store = require('../store/councilStore')

const saveCouncilConfig = (req, res) => {
  res.json({ config: store.saveConfig(req.body) })
}

module.exports = saveCouncilConfig
