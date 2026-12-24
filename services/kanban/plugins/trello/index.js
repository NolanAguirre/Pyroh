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

  // The worker owns the advisory lock from start through stop. Keep HTTP calls
  // and checkpoints in one queue for that lease, including scheduled imports.
  let pending = Promise.resolve()
  let timer
  let sync
  const enqueue = operation => {
    const result = pending.then(operation)
    pending = result.catch(() => {})
    return result
  }

  const start = context => {
    sync = createSync(pool, config, context)
    const schedule = async () => {
      if (context.signal.aborted) return
      let delay = config.pollMs
      try {
        await enqueue(sync.poll)
      } catch (error) {
        if (context.signal.aborted) return
        context.log.warn('Trello import failed', error.status || '')
        delay = Math.max(delay, error.retryAfterMs || 0)
      }
      if (!context.signal.aborted) timer = setTimeout(schedule, delay)
    }
    schedule()
  }

  const handle = async event => {
    if (event.entity_type !== 'card' || event.operation !== 'update' ||
      event.before?.column_id === event.after?.column_id || !event.after || event.after.archived_at) return
    await enqueue(() => sync.move(event))
  }

  const stop = async () => {
    clearTimeout(timer)
    await pending
    sync = null
  }

  return { ...descriptor, start, handle, stop }
}

module.exports = { createTrelloPlugin }
