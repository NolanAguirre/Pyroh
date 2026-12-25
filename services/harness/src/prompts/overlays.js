const path = require('path')
const config = require('../config')
const { TEMPLATES } = require('./templates')
const { errorMessage } = require('../store/formatError')

const log = message => { process.stdout.write(`[${new Date().toISOString()}] [plugins] ${message}\n`) }

const cache = new WeakMap()
const resolve = (context = {}, provider = context.provider) => {
  const cached = cache.get(context)
  if (cached?.has(provider)) return cached.get(provider)
  // Load lazily: plugins can import the SDK and prompt helpers themselves.
  const { loadPlugins } = require('../registry/sources')
  const { validatePromptOverlay } = require('../sdk')
  const store = require('../store/workspaceStore')
  const workspace = context.workspace
    || (context.workspaceId ? store.loadWorkspace(context.workspaceId, config.writeDir) : null)
    || (context.cwd && !context.workspaceId ? store.findWorkspaceByCwd(context.cwd, config.writeDir) : null)
    || (context.cwd ? { id: context.cwd, cwd: context.cwd, name: path.basename(context.cwd) } : null)
  const pluginContext = { ...context, provider, workspace }
  // A broken plugin loses only its own prompts. Load errors are already
  // reported by the plugin loader; failures found here are listed in `errors`.
  const errors = []
  const fail = (plugin, error) => {
    const message = errorMessage(error)
    log(`skipped prompts from ${plugin.file || plugin.name}: ${message}`)
    errors.push({ scope: plugin.scope, name: plugin.name, file: plugin.file, error: message })
  }
  const units = []
  for (const plugin of loadPlugins(workspace)) {
    if (!plugin.exports) continue
    try {
      const layers = [plugin.exports.prompts, plugin.exports.getPrompts?.(pluginContext)]
        .filter(value => value != null).map(value => validatePromptOverlay(value))
      if (layers.length) units.push({ plugin, layers })
    } catch (error) { fail(plugin, error) }
  }
  // Layers are plain data here. A unit that cannot be applied is dropped and
  // the rest are applied again from a clean state.
  const build = () => {
    const entries = new Map(TEMPLATES.map(entry => [entry.id, { ...entry }]))
    const definitions = new Map()
    const edits = new Map()
    const sources = new Map()
    const triggers = new Map()
    const rewrites = []
    const blame = (unit, run) => {
      try { run() } catch (error) { throw Object.assign(new Error(errorMessage(error)), { unit }) }
    }
    for (const unit of units) blame(unit, () => {
      for (const layer of unit.layers) {
        for (const [id, value] of Object.entries(layer.templates || {})) {
          const edit = typeof value === 'string' ? { template: value } : value
          const previous = entries.get(id)
          if (!previous && edit.template === undefined) throw new Error(`prompt ${id} requires a template`)
          const entry = { id, name: id, group: 'plugins', description: 'Plugin prompt', usedBy: [unit.plugin.file], vars: [],
            ...previous, ...edit }
          const variables = [...entry.template.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1])
          if (!previous && edit.vars === undefined) entry.vars = [...new Set(variables)].map(name => ({ name, description: name }))
          if (variables.some(name => !entry.vars.some(variable => variable.name === name)) ||
              (previous && variables.some(name => !previous.vars.some(variable => variable.name === name)))) throw new Error(`prompt ${id} uses undeclared variables`)
          entries.set(id, entry)
          if (previous) edits.set(id, { ...edits.get(id), ...edit })
          else definitions.set(id, entry)
          sources.set(id, unit.plugin.file)
        }
        for (const [id, trigger] of Object.entries(layer.triggers || {})) triggers.set(id, { ...triggers.get(id), ...trigger })
        if (layer.rewritePrompt) rewrites.push(Object.assign((...args) => layer.rewritePrompt(...args), { file: unit.plugin.file }))
      }
    })
    let included = null
    const excluded = new Set()
    for (const unit of units) blame(unit, () => {
      for (const layer of unit.layers) {
        for (const id of [...(layer.include || []), ...(layer.exclude || []), ...Object.keys(layer.triggers || {})]) {
          if (!entries.has(id)) throw new Error(`prompt overlay references unknown prompt: ${id}`)
        }
        if (layer.include) {
          included = new Set(layer.include)
          excluded.clear()
        }
        for (const id of layer.exclude || []) excluded.add(id)
      }
    })
    return { entries, definitions, edits, sources, triggers, rewrites, context: pluginContext, errors,
      enabled: id => (!included || included.has(id)) && !excluded.has(id) }
  }
  let result = null
  while (!result) {
    try { result = build() } catch (error) {
      if (!units.includes(error.unit)) throw error
      units.splice(units.indexOf(error.unit), 1)
      fail(error.unit.plugin, error)
    }
  }
  const values = cached || new Map()
  values.set(provider, result)
  cache.set(context, values)
  return result
}

module.exports = { resolve }
