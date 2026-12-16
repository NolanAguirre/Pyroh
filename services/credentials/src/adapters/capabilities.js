import { validBinding } from '../../client/protocol.js'
import { openai } from './openai/index.js'
import { anthropic } from './anthropic/index.js'
import { cursor } from './cursor/index.js'
import { xai } from './xai/index.js'
import { google } from './google/index.js'
import { logins } from './logins/index.js'
import { fal } from './fal/index.js'
import { linear } from './linear/index.js'

// Allowed configurations only. A purpose needs an explicit registration and
// the service still needs a grant for that purpose and account.
export const catalog = Object.freeze({ openai, anthropic, cursor, xai, google, logins, fal, linear })
for (const methods of Object.values(catalog)) {
  for (const roles of Object.values(methods)) Object.freeze(roles)
  Object.freeze(methods)
}

const label = value => typeof value === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/.test(value)
const handler = value => typeof value === 'function'
const invalid = () => {
  throw new Error('invalid_adapter')
}

// Register once per provider UUID and purpose, using trusted static labels.
// A usage endpoint declares { source, scope, metrics: { [metric]: unit }, readPage }.
export const defineAdapter = (provider, config) => {
  const { providerId, purpose, authType, access, validate, health, usage } = config ?? {}
  if (!label(provider) || !Object.hasOwn(catalog, provider) || !label(authType) ||
      !Object.hasOwn(catalog[provider], authType) || !catalog[provider][authType].includes(access) ||
      !validBinding('bind', { providerId, purpose, newWork: true }) ||
      (validate !== undefined && !handler(validate)) || (health !== undefined && !handler(health))) invalid()

  const reporting = access === 'reporting'
  const metrics = []
  if (usage !== undefined) {
    if ((!reporting && access !== 'subscription') || !handler(usage?.readPage) ||
        !label(usage.source) || !label(usage.scope) || !usage.metrics) invalid()
    for (const [metric, unit] of Object.entries(usage.metrics)) {
      if (!label(metric) || !label(unit)) invalid()
      metrics.push(Object.freeze({ metric, unit }))
    }
    if (!metrics.length) invalid()
  }

  const connection = Object.freeze({
    provider, providerId, purpose, authType, access,
    validation: handler(validate),
    health: handler(health),
    usage: Object.freeze({
      supported: metrics.length > 0,
      requiresReportingGrant: reporting,
      source: usage?.source ?? null,
      scope: usage?.scope ?? null,
      metrics: Object.freeze(metrics)
    })
  })
  return { connection, validate, health, readPage: usage?.readPage }
}
