const config = require('../config')
const { saveSessionDefaults } = require('../store/sessionDefaults')

const saveDefaults = (req, res) => {
  res.json(saveSessionDefaults(req.body, config.writeDir))
}

module.exports = saveDefaults
