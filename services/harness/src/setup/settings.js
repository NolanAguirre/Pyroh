const catalog = require('./catalog')
const { projectComponents, profileName, componentFiles, copyDefaults, writeChanges } = require('./envFiles')
const { effectiveValue } = require('./values')

async function layout(profile) {
  const ids = await projectComponents()
  return new Map(await Promise.all(ids.map(async id => [id, await componentFiles(id, profile)])))
}

const unknownField = {
  kind: 'system',
  sensitive: true,
  description: 'The component launcher loads this additional environment variable from its env directory.',
}

function privateUrl(key, value) {
  if (!value || !/(?:_URL|_TARGET)$/.test(key)) return false
  try {
    const url = new URL(value)
    return Boolean(url.username || url.password || url.search || url.hash)
  } catch {
    return true
  }
}

function booleanValue(value, metadata) {
  if (metadata.encoding === 'zero-disables') return value !== '0'
  if (metadata.encoding === 'numeric' || metadata.encoding === 'flexible') return /^(1|true|on|yes)$/i.test(value.trim())
  return value === 'true'
}

async function describeField(component, key, metadata, files, harness, profile) {
  let state
  if (metadata.scope === 'launcher') {
    const value = process.env[key] || (key === 'ENV_USER' ? profile : './env-dir')
    state = { source: process.env[key] ? 'environment' : 'default', configured: true, value }
  } else {
    state = await effectiveValue(component, key, files, harness)
  }
  const field = {
    key, description: metadata.description,
    kind: state.unmanaged ? 'system' : metadata.kind,
    configured: state.configured, source: state.source,
    required: metadata.required, requiredWhen: metadata.requiredWhen, options: metadata.options,
    placeholder: metadata.placeholder, unmanaged: state.unmanaged,
  }
  if (state.source === 'unset' && metadata.fallback !== undefined) {
    return { ...field, configured: true, source: 'default', value: String(metadata.fallback) }
  }
  if (privateUrl(key, state.value)) {
    if (field.kind !== 'system') field.kind = 'secret'
  } else if (state.value !== undefined && !metadata.sensitive) {
    field.value = metadata.kind === 'boolean' ? String(booleanValue(state.value, metadata)) : state.value
  }
  return field
}

async function status() {
  const profile = profileName()
  const directories = await layout(profile)
  const harness = directories.get('services/harness')
  const components = await Promise.all(Array.from(directories, async ([id, files]) => {
    const definitions = Object.hasOwn(catalog, id) ? catalog[id] : {}
    const keys = new Set([...Object.keys(definitions), ...files.defaults.keys(), ...files.overrides.keys()])
    const fields = []
    for (const key of [...keys].sort()) {
      const definition = Object.hasOwn(definitions, key) ? definitions[key] : unknownField
      fields.push(await describeField(id, key, definition, files, harness, profile))
    }
    const byKey = new Map(fields.map(field => [field.key, field]))
    for (const field of fields) {
      const when = field.requiredWhen
      const trigger = when && typeof when === 'object' && byKey.get(when.key)
      const required = field.required || (trigger && (when.value === undefined ? trigger.configured : trigger.value === when.value))
      field.missing = !field.unmanaged && !field.configured && Boolean(required)
    }
    return { id, fields }
  }))
  return { profile, components }
}

const badRequest = message => Object.assign(new Error(message), { status: 400 })

function settingValue(metadata, key, value) {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value) || Buffer.byteLength(value) > 16384) {
    throw badRequest(`Enter one line of text for ${key} (up to 16 KiB).`)
  }
  if (metadata.kind === 'boolean') {
    if (value !== 'true' && value !== 'false') throw badRequest(`Choose on or off for ${key}.`)
    if (['zero-disables', 'numeric'].includes(metadata.encoding)) return value === 'true' ? '1' : '0'
  }
  if (key === 'HARNESS_DISCOVERY_KEY' && value && value.trim().length < 32) {
    throw badRequest('Use a random discovery key of at least 32 characters.')
  }
  if (value && metadata.options && !metadata.options.includes(value)) throw badRequest(`Choose a listed value for ${key}.`)
  return value
}

async function save(changes) {
  if (!Array.isArray(changes) || !changes.length) throw badRequest('Select at least one change to save.')
  const directories = await layout(profileName())
  const seen = new Set()
  const edits = changes.map(change => {
    const { component, key, value } = change || {}
    const files = directories.get(component)
    const definitions = files && Object.hasOwn(catalog, component) && catalog[component]
    const metadata = definitions && typeof key === 'string' && Object.hasOwn(definitions, key) && definitions[key]
    if (!metadata || metadata.kind === 'system' || metadata.scope === 'launcher') {
      throw badRequest('Only listed feature settings and credentials can be edited in Setup.')
    }
    const existing = files.overrides.get(key)
    if (existing && !existing.isFile()) throw badRequest(`${key} is managed outside Setup.`)
    const id = `${component}/${key}`
    if (seen.has(id)) throw badRequest(`Only one change per setting is allowed for ${id}.`)
    seen.add(id)
    return { files, key, value: settingValue(metadata, key, value) }
  })
  await writeChanges(edits)
  return status()
}

async function initialize() {
  const directories = await layout(profileName())
  let created = 0
  for (const files of directories.values()) created += await copyDefaults(files)
  return { ...await status(), created }
}

// Keep a status refresh or a second edit from observing a half-applied batch.
let pending = Promise.resolve()
function enqueue(operation) {
  const result = pending.then(operation)
  pending = result.catch(() => {})
  return result
}

module.exports = {
  status: () => enqueue(status),
  initialize: () => enqueue(initialize),
  save: changes => enqueue(() => save(changes)),
}
