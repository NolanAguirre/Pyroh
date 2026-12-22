const integrations = require("../integrations")
const modelCatalog = require("../modelCatalog")

const integratedIds = new Set(Object.values(integrations))

module.exports = modelCatalog(id => integratedIds.has(id))
