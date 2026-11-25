const crypto = require('crypto')
const path = require('path')
const config = require('../config')
const { readJson, writeJson } = require('../store/jsonFile')
const { unavailable } = require('./common')

const pending = new Map()
const recent = new Map()
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')

// Store only normalized public fields. Scope includes a credential fingerprint, never the key.
const cached = async ({ id, scope, range, ttl = 300000, refresh, load }) => {
  const key = digest([id, scope, range?.start, range?.end])
  const file = path.join(config.writeDir, 'provider-usage', `${key}.json`)
  if (pending.has(key)) return pending.get(key)
  let previous
  try { previous = readJson(file) } catch { previous = null }
  const now = Date.now()
  const last = recent.get(key)
  if (last && now - last.at < (refresh ? 10000 : ttl)) return last.value
  if (!refresh && previous && now - Date.parse(previous.fetchedAt) < ttl) return previous
  const work = (async () => {
    let value
    try {
      const result = await load()
      const fetchedAt = new Date().toISOString()
      value = { ...result, fetchedAt, lastAttemptAt: fetchedAt, staleAfterMs: ttl }
      if (['available', 'partial'].includes(value.status)) {
        try { writeJson(file, value) } catch {
          value = { ...value, message: `${value.message || ''} Usage history cache could not be saved.`.trim() }
        }
      }
    } catch (err) {
      const status = err.usageStatus || 'unavailable'
      const message = err.usageStatus ? err.message : 'Could not read provider usage. Try again later.'
      const lastAttemptAt = new Date().toISOString()
      // Permission loss must not reveal a prior account's cached data.
      value = previous && status !== 'missing_credentials'
        ? { ...previous, status: 'stale', message: `${message} Showing the last successful snapshot.`, lastAttemptAt }
        : { ...unavailable(status, message), fetchedAt: null, lastAttemptAt, staleAfterMs: ttl }
    }
    recent.set(key, { at: Date.now(), value })
    if (recent.size > 100) recent.delete(recent.keys().next().value)
    return value
  })().finally(() => pending.delete(key))
  pending.set(key, work)
  return work
}

module.exports = { cached, digest }
