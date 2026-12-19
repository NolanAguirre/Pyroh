const { listProviders } = require('../../agents/driver')
const { normalizeCodexOptions } = require('../../agents/providers/codexOptions')
const { normalizeGrokOptions } = require('../../agents/providers/grokOptions')
const { normalizeClaudeOptions } = require('../../agents/providers/claudeOptions')

const fail = (message, status = 400) => Object.assign(new Error(message), { status })
const memberName = (member) => member.name || member.id
const object = (value, name) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(`${name} must be an object`)
  return value
}
const keys = (value, allowed, name) => {
  object(value, name)
  for (const key of Object.keys(value)) if (!allowed.includes(key)) throw fail(`Unknown ${name} field: ${key}`)
}
const integer = (value, name, minimum, maximum) => {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw fail(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
  return value
}
const text = (value, name, maximum) => {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw fail(`${name} must be nonempty text of at most ${maximum} characters`)
  }
  return value
}
const normalizeMember = (value, index) => {
  keys(value, ['id', 'name', 'prompt', 'provider', 'model', 'codex', 'grok', 'claude'], 'member')
  const id = value.id === undefined ? `member_${index + 1}` : value.id
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw fail('Invalid member id')
  const optional = {}
  for (const [field, maximum] of [['name', 200], ['prompt', 50000]]) {
    if (value[field] === undefined) continue
    if (typeof value[field] !== 'string' || value[field].length > maximum) {
      throw fail(`Member ${field} must be text of at most ${maximum} characters`)
    }
    optional[field] = field === 'name' ? value[field].trim() : value[field]
  }
  if (!listProviders().includes(value.provider)) throw fail(`Unknown provider: ${value.provider}`)
  if (require(`../../agents/providers/${value.provider}`).implemented === false) throw fail(`Provider unavailable: ${value.provider}`)
  const model = text(value.model, 'model', 200).trim()
  for (const name of ['codex', 'grok', 'claude']) {
    if (value[name] !== undefined && name !== value.provider) throw fail(`${name} options require the ${name} provider`)
    if (value[name] !== undefined) object(value[name], `${name} options`)
  }
  const normalizers = { codex: normalizeCodexOptions, grok: normalizeGrokOptions, claude: normalizeClaudeOptions }
  let options = {}
  try {
    if (Object.hasOwn(normalizers, value.provider)) options = {
      [value.provider]: normalizers[value.provider](value.provider === 'codex'
        ? { sandbox: 'read-only', ...value.codex } : value[value.provider]),
    }
  } catch (error) { throw fail(error.message) }
  return { id, ...optional, provider: value.provider, model, ...options }
}
const briefs = (value, members) => {
  keys(value, members.map(member => member.id), 'briefs')
  return Object.fromEntries(members.map(member => [member.id, text(value[member.id], `brief for ${member.id}`, 50000)]))
}
const defaults = () => ({ members: [], maxRounds: 3, timeoutMs: 1800000, turnTimeoutMs: 300000 })
const normalize = (value) => {
  keys(value, ['members', 'maxRounds', 'timeoutMs', 'turnTimeoutMs'], 'council configuration')
  if (!Array.isArray(value.members) || value.members.length < 2 || value.members.length > 10) {
    throw fail('A council needs between 2 and 10 members')
  }
  const members = value.members.map(normalizeMember)
  if (new Set(members.map(member => member.id)).size !== members.length) throw fail('Member ids must be unique')
  const settings = { ...defaults(), ...value }
  return {
    members,
    maxRounds: integer(settings.maxRounds, 'maxRounds', 1, 10),
    timeoutMs: integer(settings.timeoutMs, 'timeoutMs', 1000, 7200000),
    turnTimeoutMs: integer(settings.turnTimeoutMs, 'turnTimeoutMs', 1000, 1800000),
  }
}

module.exports = { defaults, normalize, fail, keys, text, briefs, memberName }
