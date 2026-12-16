import { createServiceClient } from '../../client/index.js'
import { validBinding } from '../../client/protocol.js'
import { defineAdapter } from './capabilities.js'
import { timestamp } from './observations.js'
import { clientFailure, createRunner } from './runner.js'
import { readUsage } from './usage.js'

export { catalog } from './capabilities.js'
export { httpFailure } from './runner.js'

const status = (connection, result) => ({
  connection,
  checkedAt: new Date().toISOString(),
  ...result
})

const metadata = (binding, data) => {
  const { providerId, accountId, purpose, credentialId, revision } = data
  const current = { providerId, accountId, purpose, credentialId, revision }
  const updatedAt = timestamp(data.updatedAt)
  const revokedAt = timestamp(data.revokedAt)
  if (!validBinding('use', current) || !updatedAt || (data.revokedAt !== null && !revokedAt) ||
      Object.keys(binding).some(key => current[key] !== binding[key])) return { status: 'credentials_unavailable' }
  return { status: 'ok', binding: current, updatedAt, revokedAt }
}

// One registry per service identity. Only trusted setup code registers
// adapters. Providers never receive the client, token path or admin rights.
export const createAdapterRegistry = ({ tokenPath }) => {
  const client = createServiceClient({ tokenPath })
  const adapters = new Map()
  const key = ({ providerId, purpose }) => providerId + '/' + purpose
  const list = () => Array.from(adapters.values(), adapter => adapter.connection)

  const register = (provider, config) => {
    const adapter = defineAdapter(provider, config)
    const { connection } = adapter
    if (adapters.has(key(connection)) || list().some(item =>
      item.providerId === connection.providerId && item.provider !== provider
    )) throw new Error('adapter_conflict')
    adapters.set(key(connection), { ...adapter, run: createRunner(tokenPath) })
    return connection
  }

  const invoke = async (action, input, request) => {
    let connection = null
    try {
      const binding = Object.freeze({ ...input })
      const operation = action === 'bind' || action === 'metadata' ? action : 'use'
      if (!validBinding(operation, binding)) return status(null, { status: 'invalid_request' })
      const adapter = adapters.get(key(binding))
      if (!adapter) return status(null, { status: 'not_registered' })
      connection = adapter.connection
      if (action === 'bind') {
        return status(connection, { status: 'ok', binding: await client.bind(binding) })
      }
      if (action === 'metadata') {
        return status(connection, metadata(binding, await client.metadata(binding)))
      }
      if (action === 'usage') {
        return status(connection, await readUsage(adapter, binding, request))
      }

      // validate and health return { status: 'ok' } or a safe failure.
      // Never forward arbitrary fields from successful probes.
      const handler = adapter[action]
      if (!handler) return status(connection, { status: 'unsupported' })
      const decode = () => ({ status: 'ok' })
      return status(connection, await adapter.run(handler, { connection, binding }, decode, performance.now() + 15000))
    } catch (error) {
      if (connection && (action === 'bind' || action === 'metadata')) {
        return status(connection, clientFailure(error, connection, action))
      }
      return status(connection, { status: 'provider_error' })
    }
  }

  const usage = (binding, request) => invoke('usage', binding, request)
  return {
    register,
    list,
    bind: selection => invoke('bind', selection),
    metadata: selection => invoke('metadata', selection),
    validate: binding => invoke('validate', binding),
    health: binding => invoke('health', binding),
    usage,
    collect: requests => Promise.all(requests.map(item => usage(item?.binding, item)))
  }
}
