const { adminRoute } = require('../distributed/admin/request')
const { publicConfiguration } = require('../distributed/admin/configuration')

module.exports = adminRoute([], (_req, res) => res.json(publicConfiguration()))
