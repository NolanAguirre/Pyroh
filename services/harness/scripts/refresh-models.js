#!/usr/bin/env node
// Query each provider for its models and write src/agents/models.json, which
// GET /api/providers serves. A provider that fails keeps its previous list.
const { refreshModels } = require('../src/agents/modelCatalog')

if (require.main === module) {
  refreshModels().then(() => process.exit(0), (err) => {
    process.stderr.write(`${err && err.stack ? err.stack : err}\n`)
    process.exit(1)
  })
}

module.exports = { refreshModels }
