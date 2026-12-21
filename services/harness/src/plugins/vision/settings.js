const crypto = require('crypto')
const { DatabaseSync } = require('node:sqlite')
const config = require('../../config')
const { listProviders } = require('../../agents/driver')

// Database-backed settings for the recursive Vision mode: who implements the
// agreed step and how many complete cycles one run may perform.
const createVisionModeSettings = (dbPath = config.dbPath) => {
  const limits = { cycleCount: { minimum: 1, maximum: 20 } }
  const defaults = () => ({ implementer: { provider: 'codex', model: 'gpt-6-astra' }, cycleCount: 3, completeVision: false })
  const fail = (message, status = 400) => Object.assign(new Error(message), { status })
  let db = null

  const open = () => {
    if (db) return db
    const next = new DatabaseSync(dbPath)
    try {
      next.exec('PRAGMA busy_timeout = 2000')
      next.exec('PRAGMA foreign_keys = ON')
      const table = next.prepare("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = 'vision_mode_setting'").get()
      if (!table) throw fail(`main.vision_mode_setting is missing in ${dbPath}; run \`make db.harness.deploy\``, 503)
    } catch (error) {
      next.close()
      throw error
    }
    db = next
    return db
  }

  const query = (action) => {
    try { return action(open()) }
    catch (error) {
      if (error.status) throw error
      throw fail(`Vision mode settings are unavailable: ${error.message}`, 503)
    }
  }

  const plain = (value, allowed, name) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(`${name} must be an object`)
    for (const key of Object.keys(value)) if (!allowed.includes(key)) throw fail(`Unknown ${name} field: ${key}`)
    return value
  }

  const normalizeImplementer = (value) => {
    plain(value, ['provider', 'model'], 'implementer')
    if (!listProviders().includes(value.provider)) throw fail(`Unknown provider: ${value.provider}`)
    if (require(`../../agents/providers/${value.provider}`).implemented === false) throw fail(`Provider unavailable: ${value.provider}`)
    if (typeof value.model !== 'string' || !value.model.trim() || value.model.length > 200) {
      throw fail('model must be nonempty text of at most 200 characters')
    }
    return { provider: value.provider, model: value.model.trim() }
  }

  const normalizeCycleCount = (value) => {
    const { minimum, maximum } = limits.cycleCount
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw fail(`cycleCount must be an integer between ${minimum} and ${maximum}`)
    }
    return value
  }

  const normalizeCompleteVision = (value = false) => {
    if (typeof value !== 'boolean') throw fail('completeVision must be a boolean')
    return value
  }

  const normalize = (value) => {
    plain(value, ['implementer', 'cycleCount', 'completeVision'], 'vision mode settings')
    return {
      implementer: normalizeImplementer(value.implementer),
      cycleCount: normalizeCycleCount(value.cycleCount),
      completeVision: normalizeCompleteVision(value.completeVision),
    }
  }

  const read = () => query((database) => {
    const row = database.prepare('SELECT implementer_provider, implementer_model, cycle_count, complete_vision FROM main.vision_mode_setting LIMIT 1').get()
    if (!row) return defaults()
    return {
      implementer: { provider: row.implementer_provider, model: row.implementer_model },
      cycleCount: Number(row.cycle_count),
      completeVision: Boolean(row.complete_vision),
    }
  })

  const save = (value) => {
    const settings = normalize(value)
    const { provider, model } = settings.implementer
    return query((database) => {
      database.exec('BEGIN IMMEDIATE')
      try {
        database.prepare('INSERT OR IGNORE INTO main.provider (name) VALUES (?)').run(provider)
        const existing = database.prepare('SELECT id FROM main.vision_mode_setting LIMIT 1').get()
        if (existing) {
          database.prepare(`
            UPDATE main.vision_mode_setting
            SET implementer_provider = ?, implementer_model = ?, cycle_count = ?, complete_vision = ?, updated_at = ?
            WHERE id = ?
          `).run(provider, model, settings.cycleCount, Number(settings.completeVision), Date.now(), existing.id)
        } else {
          database.prepare(`
            INSERT INTO main.vision_mode_setting (id, implementer_provider, implementer_model, cycle_count, complete_vision, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(crypto.randomUUID(), provider, model, settings.cycleCount, Number(settings.completeVision), Date.now())
        }
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
      return settings
    })
  }

  const close = () => {
    db?.close()
    db = null
  }

  return { defaults, limits, normalize, normalizeImplementer, normalizeCycleCount, normalizeCompleteVision, read, save, close }
}

module.exports = createVisionModeSettings
