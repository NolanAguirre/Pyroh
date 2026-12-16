import { performance } from 'node:perf_hooks'
import { adminActions, deadlineMs, imports, maxSecretBytes, validBinding } from './protocol.js'
import { exchange } from './transport.js'

// No cache, retries or fallback. Each call reads its own token and checks current
// policy and revision. After a committed rotation/revocation, already authorized
// deliveries have at most 5 seconds from call start, including the callback.
// Pass the signal to the provider call. Never retain, return or log secret bytes.
const createClient = (name, tokenPath) => {
  const active = new Set()
  const invalidate = () => {
    for (const controller of active) controller.abort(new Error('credentials_invalidated'))
  }

  const invoke = async (action, binding, secret, consume) => {
    const controller = new AbortController()
    const { signal } = controller
    const deadline = performance.now() + deadlineMs
    const expire = () => controller.abort(new Error('credentials_timeout'))
    const timer = setTimeout(expire, deadlineMs)
    const output = Buffer.alloc(maxSecretBytes)
    active.add(controller)
    try {
      if (!validBinding(action, binding) || (action === 'use' && typeof consume !== 'function') ||
          (imports.includes(action) && (!Buffer.isBuffer(secret) || !secret.length || secret.length > maxSecretBytes))) {
        throw new Error('invalid_request')
      }
      const data = await exchange({ name, tokenPath }, action, binding, secret, signal, output)
      if (performance.now() >= deadline) expire()
      signal.throwIfAborted()
      if (action === 'bind') {
        const { providerId, accountId, purpose, credentialId, revision } = data
        const selected = { providerId, accountId, purpose, credentialId, revision }
        if (!validBinding('use', selected) || providerId !== binding.providerId || purpose !== binding.purpose ||
            (binding.accountId && accountId !== binding.accountId) ||
            (binding.credentialId && credentialId !== binding.credentialId)) throw new Error('credentials_unavailable')
        return selected
      }
      if (action !== 'use') return data
      const cancelled = new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          output.fill(0)
          reject(signal.reason)
        }, { once: true })
      })
      try {
        await Promise.race([cancelled, consume(data, signal)])
      } catch {
        throw new Error('credential_use_failed')
      }
      if (performance.now() >= deadline) expire()
      signal.throwIfAborted()
    } catch (error) {
      throw signal.aborted ? signal.reason : error
    } finally {
      clearTimeout(timer)
      active.delete(controller)
      output.fill(0)
      if (Buffer.isBuffer(secret)) secret.fill(0)
    }
  }
  return { invoke, invalidate }
}

export const createServiceClient = ({ tokenPath }) => {
  const { invoke, invalidate } = createClient('service', tokenPath)
  return {
    bind: binding => invoke('bind', binding),
    metadata: binding => invoke('metadata', binding),
    withSecret: (binding, consume) => invoke('use', binding, undefined, consume),
    invalidate
  }
}

// add, replace and rotate take ownership of the caller's Buffer and wipe it.
// A timed-out write may have committed. Consult masked metadata before retrying.
export const createAdminClient = ({ tokenPath }) => {
  const { invoke, invalidate } = createClient('admin', tokenPath)
  const methods = adminActions.map(action => [
    action, imports.includes(action)
      ? (binding, secret) => invoke(action, binding, secret)
      : binding => invoke(action, binding)
  ])
  return { ...Object.fromEntries(methods), invalidate }
}
