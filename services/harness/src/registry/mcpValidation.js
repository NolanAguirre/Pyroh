const invalid = (message, status = 400) => Object.assign(new Error(message), { status })
const object = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid(`${label} must be a plain object`)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key) || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) throw invalid(`${label} contains an unsafe field`)
  }
  return value
}
const fields = (value, allowed, label) => {
  object(value, label)
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw invalid(`Unknown ${label} field: ${key}`)
  return value
}
const string = (value, label, max = 200) => {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > max) throw invalid(`${label} must be a nonempty trimmed string of at most ${max} characters`)
  return value
}
const localId = (value) => {
  string(value, 'MCP id', 80)
  if (!/^[a-z0-9][a-z0-9-]*$/.test(value) || ['constructor', 'prototype'].includes(value)) throw invalid('MCP id must contain lowercase letters, digits, and hyphens')
  return value
}
const reference = (value) => {
  string(value, 'MCP reference', 200)
  if (!/^[a-z0-9][a-z0-9_-]*(?::[a-z0-9][a-z0-9-]*)?$/.test(value)) throw invalid('Invalid MCP reference')
  return value
}
const strings = (value, label, validate = item => string(item, label)) => {
  if (!Array.isArray(value) || value.length > 100) throw invalid(`${label} must be an array of at most 100 strings`)
  return [...new Set(value.map(validate))]
}
const SETTINGS = ['enabled', 'alwaysInclude', 'aliases', 'keywords', 'promptTriggers']
const settings = (value) => {
  fields(value, SETTINGS, 'MCP settings')
  const result = {}
  for (const key of ['enabled', 'alwaysInclude']) {
    if (value[key] === undefined) continue
    if (typeof value[key] !== 'boolean') throw invalid(`${key} must be a boolean`)
    result[key] = value[key]
  }
  if (value.aliases !== undefined) result.aliases = strings(value.aliases, 'aliases', item => {
    reference(item)
    if (item.includes(':')) throw invalid('Aliases cannot contain a colon')
    return item
  })
  if (value.keywords !== undefined) result.keywords = strings(value.keywords, 'keywords')
  if (value.promptTriggers !== undefined) result.promptTriggers = strings(value.promptTriggers, 'promptTriggers', item => {
    string(item, 'prompt trigger id')
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(item)) throw invalid('Invalid prompt trigger id')
    return item
  })
  return result
}
const service = (value) => {
  fields(value, ['id', 'url', 'label', 'description', ...SETTINGS], 'MCP service')
  const id = localId(value.id)
  const raw = string(value.url, 'MCP URL', 4096)
  let url
  try { url = new URL(raw) } catch { throw invalid('MCP URL must be an absolute HTTP(S) URL') }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw invalid('MCP URL must use HTTP(S), without userinfo or fragments')
  return { id, url: url.href,
    ...(value.label === undefined ? {} : { label: string(value.label, 'label') }),
    ...(value.description === undefined ? {} : { description: string(value.description, 'description', 2000) }),
    ...settings(Object.fromEntries(SETTINGS.filter(key => value[key] !== undefined).map(key => [key, value[key]]))) }
}
const services = (value) => {
  if (!Array.isArray(value) || value.length > 200) throw invalid('mcpServices must be an array of at most 200 services')
  const result = value.map(service)
  if (new Set(result.map(entry => entry.id)).size !== result.length) throw invalid('Duplicate MCP service id')
  return result
}
module.exports = { invalid, object, fields, string, localId, reference, strings, settings, service, services }
