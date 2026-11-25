const config = require('../config')
const { getSessionDefaults, validateContext } = require('../store/sessionDefaults')

const getDefaults = (req, res) => {
  const context = req.query.context === undefined ? undefined : validateContext(req.query.context)
  const defaults = getSessionDefaults(config.writeDir)
  res.set('Cache-Control', 'no-store').json(context === undefined ? defaults : defaults[context])
}

module.exports = getDefaults
