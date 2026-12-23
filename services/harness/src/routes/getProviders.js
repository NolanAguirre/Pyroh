const { listProviders } = require('../agents/driver')
const { readCatalog, catalogError } = require('../agents/modelCatalog')

const providers = listProviders().map(id => ({
  id,
  implemented: require(`../agents/providers/${id}`).implemented !== false,
}))

const getProviders = (_req, res) => {
  const catalog = readCatalog()
  res.set('Cache-Control', 'no-store').json({ providers: providers.map(({ id, implemented }) => {
    const models = catalog[id] || []
    return { id, implemented, models, error: implemented && !models.length ? catalogError(id) : null }
  }) })
}

module.exports = getProviders
