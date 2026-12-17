const council = require('../council')

const saveCouncilConfig = (req, res) => {
  res.json({ config: council.saveConfig(req.body) })
}

module.exports = saveCouncilConfig
