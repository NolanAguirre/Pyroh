const path = require('node:path')

const KANBAN_CONFIG_PATH = process.env.KANBAN_CONFIG_PATH

const loadPlugins = async pool => {
  if (KANBAN_CONFIG_PATH && !path.isAbsolute(KANBAN_CONFIG_PATH)) throw new Error('KANBAN_CONFIG_PATH must be an absolute path')
  const config = require(KANBAN_CONFIG_PATH || '../../harness')
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Kanban config must export an object')
  if (config.plugins !== undefined && !Array.isArray(config.plugins)) throw new Error('Kanban config plugins must be an array')
  const entries = [...(config.plugins || [])]
  if (config.linear?.enabled !== false) {
    const { createLinearPlugin } = require('../../plugins/linear')
    entries.unshift(() => createLinearPlugin(config.linear || {}))
  }
  if (config.trello?.enabled !== false) {
    const { createTrelloPlugin } = require('../../plugins/trello')
    entries.push(() => createTrelloPlugin(config.trello || {}, pool))
  }
  const plugins = []
  const ids = new Set()
  for (const entry of entries) {
    const descriptor = typeof entry === 'function' ? await entry() : entry
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) throw new Error('Each integration must return a plugin descriptor')
    const { id } = descriptor
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(id)) throw new Error('Plugin IDs must use 1–100 lowercase letters, numbers, dots, underscores or hyphens')
    if (ids.has(id)) throw new Error(`Duplicate integration plugin ID: ${id}`)
    ids.add(id)
    if (descriptor.version !== undefined && descriptor.version !== 1) throw new Error(`Unsupported integration version for ${id}`)
    if (descriptor.enabled !== false && typeof descriptor.handle !== 'function') throw new Error(`Integration ${id} needs a handle arrow`)
    for (const hook of ['start', 'stop']) {
      if (descriptor[hook] !== undefined && typeof descriptor[hook] !== 'function') throw new Error(`Integration ${id}.${hook} must be callable`)
    }
    plugins.push({ ...descriptor, version: 1 })
  }
  return plugins
}

module.exports = loadPlugins
