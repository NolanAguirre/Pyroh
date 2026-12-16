const { lookupLan } = require('../discovery')

module.exports = async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await lookupLan(req.body?.address))
}
