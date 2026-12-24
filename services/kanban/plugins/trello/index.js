const { readConfig } = require('./config')
const { createSync } = require('./sync')

const createTrelloPlugin = (options = {}, pool) => {
  const descriptor = { id: 'trello', version: 1 }
  if (options.enabled === false) return { ...descriptor, enabled: false }
  let config
  try {
    config = readConfig(options)
  } catch (error) {
    return { ...descriptor, enabled: false, disabledReason: error.message }
  }

  // One timer and at most one scan per advisory-lock lease. Coalesce bursts
  // of journal events, including those received during a long board scan.
  let sync
  let timer
  let running
  let dirty = false
  let earliest = 0
  let due = Infinity

  const start = context => {
    sync = createSync(pool, config, context)
    const schedule = delay => {
      if (context.signal.aborted) return
      const at = Math.max(Date.now() + delay, earliest)
      if (at >= due) return
      clearTimeout(timer)
      due = at
      timer = setTimeout(run, Math.max(0, at - Date.now()))
    }
    const run = async () => {
      due = Infinity
      if (context.signal.aborted) return
      dirty = false
      running = sync.poll()
      try {
        await running
        earliest = Date.now() + 5000
      } catch (error) {
        if (context.signal.aborted) return
        context.log.warn('Trello sync failed', error.status || error.code || '')
        earliest = Date.now() + Math.max(config.pollMs, error.retryAfterMs || 0)
      } finally {
        running = null
        schedule(dirty ? 0 : config.pollMs)
      }
    }
    sync.wake = () => {
      if (running) dirty = true
      else schedule(500)
    }
    schedule(0)
  }

  const handle = async event => {
    if (await sync.needsSync(event)) sync.wake()
  }

  const stop = async () => {
    clearTimeout(timer)
    await running?.catch(() => {})
    sync = null
  }

  return { ...descriptor, start, handle, stop }
}

module.exports = { createTrelloPlugin }
