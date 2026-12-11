const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const config = require('../src/config')
const { loadPlugins, requirePlugin } = require('../src/registry/sources')
const { resolve } = require('../src/prompts/overlays')

test('external global and workspace plugins can use the host SDK', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-plugins-')))
  const previous = config.writeDir
  config.writeDir = path.join(dir, 'data')
  t.after(() => {
    config.writeDir = previous
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const globalDir = path.join(config.writeDir, 'plugins', 'external-global')
  const workspace = { id: 'external-workspace', name: 'External workspace', cwd: path.join(dir, 'workspace') }
  fs.mkdirSync(globalDir, { recursive: true })
  fs.mkdirSync(workspace.cwd)
  fs.writeFileSync(path.join(globalDir, 'harness.plugin.ts'), `
    import { definePlugin, type PluginDefinition } from 'harness/sdk'
    export default definePlugin({
      manifest: { id: 'external-global', version: '1.0.0', sdkVersion: 1 },
      prompts: {
        templates: { externalGlobal: { template: 'Global instructions', messageTypes: ['user'], includeOnce: true } },
        triggers: { externalGlobal: { scope: 'message', patterns: [/external global/gi] } },
      },
    } satisfies PluginDefinition)
  `)
  fs.writeFileSync(path.join(workspace.cwd, 'harness.plugin.js'), `
    const { definePlugin } = require('harness/sdk')
    module.exports = definePlugin({
      manifest: { id: 'external-workspace', version: '1.0.0', sdkVersion: 1 },
      getPrompts() { return require('./helper').prompts() },
    })
  `)
  const helper = path.join(workspace.cwd, 'helper.js')
  const writeHelper = text => fs.writeFileSync(helper, `
    exports.prompts = () => require('harness/sdk').validatePromptOverlay({
      templates: { externalWorkspace: { template: ${JSON.stringify(text)} } },
    })
  `)
  writeHelper('Workspace instructions')

  const plugins = loadPlugins(workspace)
  assert.deepEqual(plugins.filter(plugin => plugin.error), [])
  assert.equal(plugins.find(plugin => plugin.scope === 'global').exports.manifest.id, 'external-global')
  assert.equal(plugins.find(plugin => plugin.scope === 'workspace').exports.manifest.id, 'external-workspace')
  const overlay = resolve({ workspace })
  assert.equal(overlay.entries.get('externalGlobal').template, 'Global instructions')
  assert.equal(overlay.triggers.get('externalGlobal').patterns[0].test('external global'), true)
  assert.equal(overlay.entries.get('externalWorkspace').template, 'Workspace instructions')

  const { evaluateConditions } = require('../src/prompt/conditions')
  const externalEffect = (appliedPromptIds, messageType = 'user') => evaluateConditions('external global', {
    workspace, first: false, skipMcp: true, appliedPromptIds, messageType,
  }).find(entry => entry.id === 'externalGlobal')?.effect
  assert.equal(externalEffect([], 'agent'), undefined)
  assert.equal(externalEffect(['externalWorkspace']), 'applied')
  assert.equal(externalEffect(['externalGlobal']), 'excluded')

  writeHelper('Updated workspace instructions')
  assert.equal(resolve({ workspace }).entries.get('externalWorkspace').template, 'Updated workspace instructions')
})

test('external plugins retain normal dependency resolution and report missing dependencies', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-plugin-deps-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const dependency = path.join(dir, 'node_modules', 'plugin-fixture')
  fs.mkdirSync(dependency, { recursive: true })
  fs.writeFileSync(path.join(dependency, 'index.js'), "module.exports = 'Local instructions'")
  const file = path.join(dir, 'harness.plugin.js')
  fs.writeFileSync(file, `
    const { definePlugin } = require('harness/sdk')
    module.exports = definePlugin({
      manifest: { id: 'external-deps', version: '1.0.0', sdkVersion: 1 },
      prompts: { templates: { externalDeps: { template: require('plugin-fixture') } } },
    })
  `)
  const plugin = requirePlugin('global', 'external-deps', file)
  assert.equal(plugin.error, null)
  assert.equal(plugin.exports.prompts.templates.externalDeps.template, 'Local instructions')

  fs.rmSync(dependency, { recursive: true })
  const broken = requirePlugin('global', 'external-deps', file)
  assert.equal(broken.exports, null)
  assert.match(broken.error, /plugin-fixture/)
})

test('broken plugins are reported and skipped without blocking prompts', t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-plugin-broken-')))
  const previous = config.writeDir
  config.writeDir = path.join(dir, 'data')
  t.after(() => {
    config.writeDir = previous
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const write = (name, text) => {
    const pluginDir = path.join(config.writeDir, 'plugins', name)
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.writeFileSync(path.join(pluginDir, 'harness.plugin.js'), text)
  }
  write('a-unresolved', "module.exports = require('missing-plugin-dependency')")
  write('b-throws', `
    module.exports = require('harness/sdk').definePlugin({
      manifest: { id: 'b-throws', version: '1.0.0', sdkVersion: 1 },
      getPrompts() { throw new Error('prompt callback failed') },
    })
  `)
  write('c-unknown', `
    module.exports = require('harness/sdk').definePlugin({
      manifest: { id: 'c-unknown', version: '1.0.0', sdkVersion: 1 },
      prompts: { templates: { cUnknown: { template: 'Dropped' } }, exclude: ['noSuchPrompt'] },
    })
  `)
  write('d-valid', `
    module.exports = require('harness/sdk').definePlugin({
      manifest: { id: 'd-valid', version: '1.0.0', sdkVersion: 1 },
      prompts: { templates: { dValid: { template: 'Still loaded' } } },
    })
  `)

  const overlay = resolve({})
  assert.equal(overlay.entries.get('dValid').template, 'Still loaded')
  assert.equal(overlay.entries.has('cUnknown'), false)
  assert.deepEqual(overlay.errors.map(item => item.name), ['b-throws', 'c-unknown'])

  const errors = require('../src/registry').pluginErrors(null)
  assert.deepEqual(errors.map(item => item.name), ['a-unresolved', 'b-throws', 'c-unknown'])
  assert.match(errors[0].error, /missing-plugin-dependency/)
  assert.match(errors[1].error, /prompt callback failed/)
  assert.match(errors[2].error, /noSuchPrompt/)
})
