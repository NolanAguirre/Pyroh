const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { once } = require('node:events')

test('HTTP serves requests while provider model discovery is still pending', { timeout: 5000 }, async t => {
  const middleware = (_req, _res, next) => next()
  let refreshStarted = false
  let finishRefresh
  const pending = new Promise(resolve => { finishRefresh = resolve })
  const dependencies = {
    express: require('express'),
    '../config': { host: '127.0.0.1', port: 0, writeDir: '/unused' },
    '../store/workspaceStore': { ensureLayout() {} },
    '../store/sessionIndex': { waitForInitialSeed() {} },
    './routes': middleware,
    './analyticsRoutes': middleware,
    './maintenance': { startMaintenance: () => () => {} },
    '../store/imageStore': { UPLOAD_JSON_LIMIT: '1mb' },
    '../../scripts/refresh-models': { refreshModels: () => { refreshStarted = true; return pending } },
    './sse': { startLifecycle: () => async () => {} },
    '../council': { startLifecycle: () => () => {} },
    '../visionMode': { startLifecycle: () => () => {} },
    '../agents/providers/codexTelemetry': { receive: middleware },
  }
  const localRequire = id => {
    if (id in dependencies) return dependencies[id]
    if (id.startsWith('../routes/') || id === '../setup/routes') return middleware
    throw new Error(`Unexpected dependency: ${id}`)
  }
  const module = { exports: {} }
  // Isolate provider, maintenance, and durable storage side effects while using
  // the real startup code and a real HTTP listener.
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/server/index'), 'utf8'), {
    require: localRequire, module, process,
  })
  t.after(() => finishRefresh())
  const server = await module.exports.start()
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  if (!server.listening) await once(server, 'listening')
  assert.equal(refreshStarted, true)
  const response = await fetch(`http://127.0.0.1:${server.address().port}/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { ok: true })
})
