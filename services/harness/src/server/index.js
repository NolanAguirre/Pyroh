const express = require('express')
const config = require('../config')
const workspaceStore = require('../store/workspaceStore')
const sessionIndex = require('../store/sessionIndex')
const routes = require('./routes')
const analyticsRoutes = require('./analyticsRoutes')
const { startMaintenance } = require('./maintenance')
const { UPLOAD_JSON_LIMIT } = require('../store/imageStore')
const { refreshModels } = require('../agents/modelCatalog')
const { startDiscovery } = require('../discovery')

const createApp = () => {
  const app = express()
  app.use('/api/setup', require('../setup/routes'))
  app.post('/api/run', require('../routes/run'))
  app.post('/api/sessions/:id/images', express.json({ limit: UPLOAD_JSON_LIMIT, inflate: false }))
  const distributedHttp = require('../distributed/flag').load('http')
  if (distributedHttp !== null) distributedHttp.mount(app)
  app.use(express.json({ limit: '4mb' }))
  app.post('/api/provider-telemetry/codex/:captureId/v1/logs', require('../agents/providers/codexTelemetry').receive)
  app.post('/api/internal/agent-operation', require('../routes/postAgentOperation'))
  app.post('/api/internal/workspace-operation', require('../routes/postWorkspaceOperation'))
  app.post('/api/internal/vision-operation', require('../routes/postVisionOperation'))
  app.use('/api/analytics', analyticsRoutes)
  app.use('/api', routes)
  app.use((err, _req, res, _next) => {
    res.status(err.status || 500).json({ error: err.message || String(err) })
  })
  app.get('/health', (_req, res) => res.json({ ok: true }))
  return app
}

const start = async () => {
  workspaceStore.ensureLayout(config.writeDir)
  let reconciled
  sessionIndex.waitForInitialSeed(new Promise(resolve => { reconciled = resolve }))
  const app = createApp()
  const stopLifecycle = require('./sse').startLifecycle()
  const stopCouncil = require('../council').startLifecycle()
  const stopPluginRuntimes = require('../harness/pluginRuntime').startLifecycle()
  let stopMaintenance = () => {}
  let stopConversion = () => {}
  let stopDiscovery = () => {}
  const server = app.listen(config.port, config.host, (err) => {
    if (err) throw err
    process.stdout.write(`harness API listening on http://${config.host}:${config.port}\n`)
    process.stdout.write(`write-dir: ${config.writeDir}\n`)
    stopMaintenance = startMaintenance({ onReconciled: reconciled })
    stopConversion = require('../store/groups/conversion').startConversion()
    stopDiscovery = startDiscovery()
    // Serve cached models immediately; provider discovery must not keep the
    // proxy's upstream port closed while external CLIs or APIs respond.
    refreshModels().catch(err => {
      process.stderr.write(`Model refresh failed; continuing with cached models: ${err && err.message ? err.message : err}\n`)
    })
  })
  const stop = () => {
    stopConversion()
    stopDiscovery()
    stopPluginRuntimes().catch(err => process.stderr.write(`Plugin runtime shutdown: ${err.message}\n`))
    stopCouncil()
    stopLifecycle().catch(err => process.stderr.write(`SSE lifecycle shutdown: ${err.message}\n`))
    stopMaintenance()
    server.close()
    server.closeAllConnections()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  process.once('exit', () => stopMaintenance())
  server.once('close', () => {
    stopConversion()
    stopDiscovery()
    stopPluginRuntimes().catch(err => process.stderr.write(`Plugin runtime shutdown: ${err.message}\n`))
    stopCouncil()
    stopLifecycle().catch(err => process.stderr.write(`SSE lifecycle shutdown: ${err.message}\n`))
    stopMaintenance()
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
  })
  return server
}

if (require.main === module) {
  start().catch(err => {
    process.stderr.write(`${err && err.stack ? err.stack : err}\n`)
    process.exitCode = 1
  })
}

module.exports = { createApp, start }
