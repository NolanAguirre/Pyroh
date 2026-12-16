const remotes = require('../server/remotes')

module.exports = async (req, res) => {
  res.json(await remotes.save(req.body))
}
