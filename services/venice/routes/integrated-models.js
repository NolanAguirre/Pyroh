const integrations = require("../integrations")

const integratedModels = (req, res) => res.json({ data: integrations })

module.exports = integratedModels
