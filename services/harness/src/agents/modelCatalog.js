const path = require('path')
const { createDriver, listProviders } = require('./driver')
const { readJson, writeJson } = require('../store/jsonFile')

const FILE = path.join(__dirname, 'models.json')
const loading = new Set()
const errors = new Map()

const loadCatalog = () => {
  try {
    const saved = readJson(FILE, {})
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return saved
  } catch (err) {
    process.stderr.write(`Could not load model catalog: ${err.message}\n`)
  }
  return {}
}

// The API owns a startup snapshot. Independent daemons can outlive an API bounce.
let catalog
const preloadCatalog = () => {
  catalog ??= loadCatalog()
}
const readCatalog = () => catalog ?? loadCatalog()

const listModels = async (name) => {
  if (require(`./providers/${name}`).implemented === false) return []
  const driver = createDriver({ provider: name })
  try {
    const models = await driver.listModels()
    if (!Array.isArray(models) || models.some(model => !model || typeof model.id !== 'string' || !model.id)) {
      throw new Error('Invalid model catalog')
    }
    if (name === 'codex' && !models.length) throw new Error('No Codex models returned')
    return models
  } finally {
    try { await driver.close() } catch { /* already closed */ }
  }
}

const refreshProvider = async (name) => {
  loading.add(name)
  try {
    const models = await listModels(name)
    const next = { ...catalog, [name]: models }
    const ordered = Object.fromEntries(listProviders().map(provider => [provider, next[provider] || []]))
    writeJson(FILE, ordered)
    catalog = ordered
    errors.delete(name)
    process.stdout.write(`${name}: ${models.length} models\n`)
  } catch (err) {
    errors.set(name, err)
    process.stderr.write(`${name}: ${err && err.message ? err.message : err} (kept ${catalog[name]?.length || 0} cached)\n`)
  } finally {
    loading.delete(name)
  }
}

const refreshModels = () => {
  preloadCatalog()
  return Promise.all(listProviders().map(refreshProvider))
}

const catalogError = (name) => {
  if (loading.has(name)) return 'Loading models…'
  const message = errors.get(name)?.message
  if (name === 'google' && /Cannot start Google/.test(message)) return 'Install the Antigravity CLI or set HARNESS_GOOGLE_BIN, then restart Harness.'
  if (name === 'google' && /auth|not signed in|agy login/i.test(message)) return 'Sign in with agy login and restart Harness.'
  return 'No models listed. Restart Harness to refresh models.'
}

module.exports = { preloadCatalog, readCatalog, refreshModels, catalogError }
