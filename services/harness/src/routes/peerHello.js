const { load } = require('../distributed/flag')

module.exports = (req, res) => res.json(load('compat').acceptHello(req))
