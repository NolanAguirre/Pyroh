const path = require('path')
const crypto = require('crypto')
const config = require('../config')
const { readJson, writeJson, ensureDir } = require('./jsonFile')
const fileLock = require('./fileLock')
const validate = require('../registry/mcpValidation')

const fileFor = workspace => workspace
  ? path.join(path.resolve(workspace.cwd), 'harness.mcp.json')
  : path.join(config.writeDir, 'mcp-registry.json')
const empty = () => ({ version: 1, revision: '0', services: [], settings: {} })
const normalize = value => {
  validate.fields(value, ['version', 'revision', 'services', 'settings'], 'MCP configuration')
  if (value.version !== 1) throw validate.invalid('Unsupported MCP configuration version')
  validate.string(value.revision, 'revision')
  const services = validate.services(value.services)
  const settings = Object.fromEntries(Object.entries(validate.object(value.settings, 'settings')).map(([id, setting]) => {
    validate.reference(id)
    if (!id.includes(':')) throw validate.invalid('Settings keys must be canonical service IDs')
    if (['harness:agents', 'harness:memory'].includes(id)) throw validate.invalid(`${id} is managed by Harness`)
    return [id, validate.settings(setting)]
  }))
  return { version: 1, revision: value.revision, services, settings }
}
const read = workspace => normalize(readJson(fileFor(workspace), empty()))
const describe = workspace => {
  try { return { scope: workspace ? 'workspace' : 'global', file: fileFor(workspace), ...read(workspace), error: null } }
  catch (error) { return { scope: workspace ? 'workspace' : 'global', file: fileFor(workspace), ...empty(), error: error.message } }
}
// Compare-and-swap prevents stale UI saves from reviving deleted settings.
const mutate = (workspace, revision, change) => {
  validate.string(revision, 'revision')
  const file = fileFor(workspace)
  ensureDir(path.dirname(file))
  const lock = fileLock.acquire(`${file}.lock`)
  try {
    const current = read(workspace)
    if (revision !== current.revision) throw validate.invalid('MCP configuration changed; reload before saving', 409)
    const next = normalize({ ...change(current), revision: crypto.randomUUID() })
    // Resolve before committing so alias collisions never become live through the API.
    require('../registry/mcp').resolve(workspace, { replacement: { scope: workspace ? 'workspace' : 'global', ...next } })
    writeJson(file, next)
    return require('../registry/mcp').describe(workspace)
  } finally { lock.release() }
}
const putService = (workspace, id, body) => {
  validate.localId(id)
  validate.fields(body, ['revision', 'service'], 'MCP service request')
  const service = validate.service({ ...validate.object(body.service, 'service'), id })
  if (body.service.id !== undefined && body.service.id !== id) throw validate.invalid('Service id must match the URL')
  return mutate(workspace, body.revision, current => ({ ...current, services: [...current.services.filter(entry => entry.id !== id), service] }))
}
const deleteService = (workspace, id, body) => {
  validate.localId(id)
  validate.fields(body, ['revision'], 'MCP delete request')
  return mutate(workspace, body.revision, current => {
    if (!current.services.some(entry => entry.id === id)) throw validate.invalid('Service is not registered in this scope', 404)
    const settings = { ...current.settings }
    delete settings[`user:${id}`]
    return { ...current, services: current.services.filter(entry => entry.id !== id), settings }
  })
}
const patchSettings = (workspace, body) => {
  validate.fields(body, ['revision', 'settings'], 'MCP settings request')
  validate.object(body.settings, 'settings')
  return mutate(workspace, body.revision, current => {
    const entries = require('../registry/mcp').resolve(workspace).services
    const settings = { ...current.settings }
    for (const [id, value] of Object.entries(body.settings)) {
      validate.reference(id)
      if (value === null) { delete settings[id]; continue }
      const entry = entries.find(entry => entry.id === id)
      if (!entry) throw validate.invalid(`Unknown MCP service: ${id}`)
      if (entry.locked) throw validate.invalid(`${id} is managed by Harness`)
      settings[id] = { ...settings[id], ...validate.settings(value) }
    }
    return { ...current, settings }
  })
}
const requestWorkspace = req => {
  if (!req.params.id) return null
  const workspace = require('./workspaceStore').loadWorkspace(req.params.id, config.writeDir)
  if (!workspace || workspace.deleted) throw validate.invalid('Workspace not found', 404)
  return workspace
}
module.exports = { fileFor, read, describe, putService, deleteService, patchSettings, requestWorkspace }
