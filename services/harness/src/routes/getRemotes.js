const remotes = require('../server/remotes')

module.exports = (_req, res) => {
  res.set('Cache-Control', 'no-store').json(remotes.settings())
}
