const { serve } = require('../distributed/peers/serve')

module.exports = (req, res) => serve(req, res, 'getPeerPage', () => ({
  after: req.query.after, hello: JSON.parse(req.query.hello),
}))
