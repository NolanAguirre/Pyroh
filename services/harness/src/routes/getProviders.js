const { listProviders } = require('../agents/driver')
const { readCatalog, refreshCodexModels, loadGoogleModels } = require('../agents/modelCatalog')

const getProviders = async (_req, res) => {
  const cached = readCatalog()
  const refresh = refreshCodexModels()
  const googleMessage = cached.google?.length ? null : await loadGoogleModels()
  // Keep ordinary picker requests fast while refreshing a usable saved catalog.
  if (!cached.codex?.length) await refresh
  const models = readCatalog()
  res.set('Cache-Control', 'no-store').json({ providers: listProviders().map(id => {
    const implemented = require(`../agents/providers/${id}`).implemented !== false
    const list = models[id] || []
    return {
      id,
      implemented,
      models: list,
      error: implemented && !list.length
        ? (id === 'google' && googleMessage) || 'No models listed. Run make services.harness.models.refresh.'
        : null,
    }
  }) })
}

module.exports = getProviders
