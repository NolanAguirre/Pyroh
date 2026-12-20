const path = require('path')
const { createDriver, listProviders } = require('./driver')
const { readJson, writeJson } = require('../store/jsonFile')

const FILE = path.join(__dirname, 'models.json')
const CODEX_TTL_MS = 5 * 60 * 1000
const RETRY_MS = 60 * 1000
const inFlight = new Map()
const refreshAfter = new Map()
const errors = new Map()
let lastGood = {}

const readCatalog = () => {
  try {
    const catalog = readJson(FILE, lastGood)
    if (catalog && typeof catalog === 'object' && !Array.isArray(catalog)) lastGood = catalog
  } catch { /* Keep serving the last readable catalog. */ }
  return lastGood
}

const listModels = async (name) => {
  if (require(`./providers/${name}`).implemented === false) return []
  // A fresh driver gives discovery its own app-server and model cache lifetime.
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

const refreshProvider = (name, { ttlMs = 0 } = {}) => {
  if (inFlight.has(name)) return inFlight.get(name)
  if (ttlMs && Date.now() < (refreshAfter.get(name) || 0)) return Promise.resolve()
  const refresh = (async () => {
    try {
      const models = await listModels(name)
      // Merge at write time so concurrent provider refreshes retain each other.
      const next = { ...readCatalog(), [name]: models }
      const ordered = Object.fromEntries(listProviders().map(provider => [provider, next[provider] || []]))
      writeJson(FILE, ordered)
      lastGood = ordered
      errors.delete(name)
      refreshAfter.set(name, Date.now() + (name === 'codex' ? CODEX_TTL_MS : ttlMs))
      process.stdout.write(`${name}: ${models.length} models\n`)
    } catch (err) {
      errors.set(name, err)
      refreshAfter.set(name, Date.now() + RETRY_MS)
      process.stderr.write(`${name}: ${err && err.message ? err.message : err} (kept ${readCatalog()[name]?.length || 0} cached)\n`)
    } finally {
      inFlight.delete(name)
    }
  })()
  inFlight.set(name, refresh)
  return refresh
}

const refreshModels = () => Promise.all(listProviders().map(name => refreshProvider(name)))
const refreshCodexModels = () => refreshProvider('codex', { ttlMs: CODEX_TTL_MS })
// Google discovery opens an ACP session. Only bootstrap an empty catalog here.
// Explicit model refreshes still pick up changes to the signed-in account.
const loadGoogleModels = async () => {
  let timer
  try {
    await Promise.race([
      refreshProvider('google', { ttlMs: RETRY_MS }),
      new Promise(resolve => { timer = setTimeout(resolve, 1500) }),
    ])
  } finally {
    clearTimeout(timer)
  }
  const error = errors.get('google')
  if (!error) return 'Loading Google models…'
  if (/Cannot start Google/.test(error.message)) return 'Install the Antigravity CLI or set HARNESS_GOOGLE_BIN.'
  if (/auth|not signed in|agy login/i.test(error.message)) return 'Sign in with agy login. Google models refresh automatically.'
  return 'Google models could not be loaded. Harness will retry automatically.'
}

module.exports = { readCatalog, refreshModels, refreshCodexModels, loadGoogleModels }
