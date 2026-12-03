const { Client } = require('pg')
const createContext = require('./context')

const pause = (milliseconds, signal) => new Promise((resolve) => {
  if (signal.aborted) {
    resolve()
    return
  }
  const finish = () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', finish)
    resolve()
  }
  const timer = setTimeout(finish, milliseconds)
  signal.addEventListener('abort', finish, { once: true })
})

const createWorker = (pool, connectionString, plugin) => {
  const shutdown = new AbortController()
  let active = null
  let completion = null
  const log = createContext(pool, plugin.id, shutdown.signal).log

  const retry = async (client, stage) => {
    // Never persist handler errors: upstream errors can contain credentials or signed URLs.
    const result = await client.query(`
      UPDATE kanban_integration.plugin
      SET attempts = LEAST(attempts + 1, 1000000),
        next_attempt_at = CLOCK_TIMESTAMP() + LEAST(60, POWER(2, LEAST(attempts, 6))) * INTERVAL '1 second',
        last_error = $2, updated_at = CLOCK_TIMESTAMP()
      WHERE plugin_id = $1 RETURNING attempts, next_attempt_at
    `, [plugin.id, `${stage} failed`])
    log.warn(`${stage} failed, attempt ${result.rows[0].attempts}, retry at ${result.rows[0].next_attempt_at.toISOString()}`)
  }

  const deliver = async (client, controller) => {
    const context = createContext(pool, plugin.id, controller.signal)
    let started = false
    try {
      while (!controller.signal.aborted) {
        const progress = await client.query(`
          SELECT position::TEXT, GREATEST(0, EXTRACT(EPOCH FROM (next_attempt_at - CLOCK_TIMESTAMP())) * 1000) AS delay
          FROM kanban_integration.plugin WHERE plugin_id = $1
        `, [plugin.id])
        const cursor = progress.rows[0]
        if (Number(cursor.delay) > 0) {
          await pause(Math.min(60000, Number(cursor.delay)), controller.signal)
          continue
        }
        if (!started) {
          try {
            await plugin.start?.(context)
            started = true
            log.info('started')
          } catch {
            if (!controller.signal.aborted) await retry(client, 'start')
            continue
          }
        }
        if (controller.signal.aborted) break
        const pending = await client.query(`
          SELECT 1 AS version, id AS event_id, position::TEXT, transaction_id::TEXT,
            captured_at, entity_type::TEXT, entity_id, operation::TEXT,
            before_data AS before, after_data AS after, changed_fields, redacted_fields,
            context_before, context_after
          FROM kanban_integration.event WHERE position > $1::BIGINT ORDER BY position LIMIT 1
        `, [cursor.position])
        const event = pending.rows[0]
        if (!event) {
          await pause(1000, controller.signal)
          continue
        }
        event.captured_at = event.captured_at.toISOString()
        try {
          await plugin.handle(event, createContext(pool, plugin.id, controller.signal, event.event_id))
        } catch {
          if (!controller.signal.aborted) await retry(client, 'handle')
          continue
        }
        // A stopped or disconnected worker must leave this event available for replay.
        if (controller.signal.aborted) break
        const acknowledged = await client.query(`
          UPDATE kanban_integration.plugin
          SET position = $2::BIGINT, attempts = 0, next_attempt_at = CLOCK_TIMESTAMP(),
            last_error = NULL, updated_at = CLOCK_TIMESTAMP()
          WHERE plugin_id = $1 AND position = $3::BIGINT
        `, [plugin.id, event.position, cursor.position])
        if (acknowledged.rowCount !== 1) throw new Error('Integration cursor ownership changed')
      }
    } finally {
      controller.abort()
      try {
        await plugin.stop?.(context)
      } catch {
        log.error('stop failed')
      }
    }
  }

  const run = async () => {
    while (!shutdown.signal.aborted) {
      const client = new Client({ connectionString, connectionTimeoutMillis: 10000 })
      const controller = new AbortController()
      active = controller
      const abort = () => controller.abort()
      shutdown.signal.addEventListener('abort', abort, { once: true })
      client.on('error', abort)
      client.on('end', abort)
      try {
        await client.connect()
        if (controller.signal.aborted) break
        // A separate namespace avoids contention or lock inversion with SQL writers.
        // This dedicated session keeps one owner per plugin across service processes.
        const lock = await client.query('SELECT PG_TRY_ADVISORY_LOCK(628194, HASHTEXT($1)) AS acquired', [plugin.id])
        if (lock.rows[0].acquired) {
          await client.query(`
            INSERT INTO kanban_integration.plugin(plugin_id) VALUES ($1)
            ON CONFLICT (plugin_id) DO NOTHING
          `, [plugin.id])
          await deliver(client, controller)
        }
      } catch {
        if (!shutdown.signal.aborted) log.error('delivery connection failed, reconnecting')
      } finally {
        controller.abort()
        shutdown.signal.removeEventListener('abort', abort)
        await client.end().catch(() => {})
        active = null
      }
      await pause(1000, shutdown.signal)
    }
  }

  const start = () => {
    if (!completion) completion = run()
  }

  const stop = async () => {
    shutdown.abort()
    active?.abort()
    await completion
  }

  return { start, stop }
}

module.exports = createWorker
