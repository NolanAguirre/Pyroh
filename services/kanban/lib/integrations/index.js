const loadPlugins = require('./loader')
const createWorker = require('./worker')

const createIntegrations = (pool, { connectionString }) => {
  let workers = []
  let started = false

  const start = async () => {
    if (started) return
    const plugins = await loadPlugins(pool)
    await pool.query('SELECT position FROM kanban_integration.event LIMIT 0')
    workers = plugins.filter((plugin) => {
      if (plugin.enabled !== false) return true
      const reason = plugin.disabledReason || (plugin.id === 'linear'
        ? 'Set linear.apiKey or linear.accessToken and linear.teamId in config, or use the adapter environment settings'
        : 'disabled by configuration')
      console.info(`[integration:${plugin.id}] inactive: ${reason}`)
      return false
    }).map((plugin) => createWorker(pool, connectionString, plugin))
    started = true
    for (const worker of workers) worker.start()
  }

  const stop = async () => {
    await Promise.all(workers.map((worker) => worker.stop()))
  }

  return { start, stop }
}

module.exports = createIntegrations
