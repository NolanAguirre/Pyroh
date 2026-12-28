const { serve } = require('../distributed/peers/serve')

module.exports = (req, res) => serve(req, res, 'acknowledgePeerPage', () => req.body)
