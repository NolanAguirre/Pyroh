import { isAbsolute } from 'node:path'
import { createServiceClient } from '../../../client/index.js'
import { validBinding } from '../../../client/protocol.js'
import { createAdapterRegistry } from '../index.js'
import { observation } from '../observations.js'

// No Linear reporting feed is configured. A response includes HTTP and
// GraphQL failures and can include a replay of the same delivery.
export const linearSyncUsage = Object.freeze({
  source: 'kanban.linear.local',
  scope: 'sync',
  metric: 'http_responses',
  unit: 'responses',
  providerUsage: 'unsupported',
  providerCost: 'unsupported'
})

const reportResponse = (observeUsage, binding, startedAt, receivedAt) => {
  if (!observeUsage) return
  const start = new Date(startedAt).toISOString()
  const end = new Date(Math.max(startedAt + 1, receivedAt)).toISOString()
  const row = observation({
    start, end, observedAt: new Date(receivedAt).toISOString(),
    availability: 'available', value: 1, attribution: { accountId: binding.accountId }
  }, {
    connection: { provider: 'linear', usage: linearSyncUsage },
    binding, metric: linearSyncUsage, range: { start, end }
  })
  return observeUsage(row)
}

export const createLinearSync = ({ tokenPath, accessToken, apiKey, observeUsage }) => {
  // Existing mappings always use a pinned account and credential, never a
  // new-work default. A failed bearer binding cannot downgrade to a key.
  const bearer = accessToken !== undefined
  const authType = bearer ? 'bearer' : 'api_key'
  const { providerId, accountId, credentialId, purpose } = (bearer ? accessToken : apiKey) ?? {}
  const selection = { providerId, accountId, credentialId, purpose }
  if (typeof tokenPath !== 'string' || !isAbsolute(tokenPath) ||
      purpose !== `linear.sync.${authType}` || !validBinding('bind', selection)) {
    throw new Error('Invalid Linear sync credential configuration')
  }
  const registry = createAdapterRegistry({ tokenPath })
  registry.register('linear', { providerId, purpose, authType, access: 'integration' })
  const client = createServiceClient({ tokenPath })

  // Only the Kanban worker retries deliveries. Never run mutations through
  // the registry's retrying probe or reporting handlers.
  const withAuthorization = async (post, signal) => {
    signal.throwIfAborted()
    const { status, binding } = await registry.bind(selection)
    if (status !== 'ok') throw new Error('Linear sync credential unavailable')
    signal.throwIfAborted()
    let result
    let startedAt
    await client.withSecret(binding, async (secret, deliverySignal) => {
      const requestSignal = AbortSignal.any([signal, deliverySignal])
      requestSignal.throwIfAborted()
      const token = secret.toString('utf8')
      if (!/^[!-~]+$/.test(token)) throw new Error('Invalid Linear credential')
      startedAt = Date.now()
      result = await post(bearer ? `Bearer ${token}` : token, requestSignal, token)
    })
    const receivedAt = Date.now()
    // Observation failure must never trigger a second mutation.
    Promise.resolve().then(() => reportResponse(observeUsage, binding, startedAt, receivedAt)).catch(() => {})
    return result
  }

  return { withAuthorization }
}
