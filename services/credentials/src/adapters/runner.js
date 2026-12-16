import { setTimeout as delay } from 'node:timers/promises'
import { createServiceClient } from '../../client/index.js'

const clientErrors = new Set([
  'access_denied', 'invalid_request', 'credential_unavailable', 'credential_use_failed',
  'identity_unavailable', 'storage_unavailable', 'credentials_unavailable',
  'credentials_timeout', 'credentials_invalidated'
])

const providerErrors = new Set([
  'invalid_credential', 'access_denied', 'unsupported', 'unsupported_metric',
  'unavailable', 'rate_limited', 'timeout', 'provider_error'
])

// Return this from a handler on HTTP failure. Never throw a response or body
// through the client boundary. Only read-only probes and pages may be retried.
export const httpFailure = response => {
  const code = response?.status
  if (code === 401) return { status: 'invalid_credential' }
  if (code === 403) return { status: 'access_denied' }
  if (code === 408 || code === 504) return { status: 'timeout' }
  if (code === 429 || code === 503) {
    const header = response.headers?.get('retry-after')?.trim()
    const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
    if (code === 429 || ms > 0) {
      return { status: 'rate_limited', retryAfterMs: ms > 0 ? ms : 1000 }
    }
  }
  return { status: code >= 500 && code < 600 ? 'unavailable' : 'provider_error' }
}

const failure = (status, reporting) => ({
  status: reporting && status === 'access_denied' ? 'missing_reporting_grant' : status
})

export const clientFailure = (error, connection, action = 'use') => {
  const code = clientErrors.has(error?.message) ? error.message : 'credentials_unavailable'
  return failure(code, action !== 'metadata' && connection.usage.requiresReportingGrant)
}

const project = async (handler, context, decode) => {
  try {
    const result = await handler(context)
    if (context.signal.aborted) return { status: 'timeout' }
    const status = result?.status
    if (status === 'ok') return decode(result)
    if (status === 'rate_limited') {
      const ms = result.retryAfterMs
      const retryAfterMs = typeof ms === 'number' && ms > 0 ? Math.min(Math.ceil(ms), 86400000) : 1000
      return { status, retryAfterMs }
    }
    if (providerErrors.has(status)) return failure(status, context.connection.usage.requiresReportingGrant)
  } catch {
    // Provider exceptions may contain request URLs, headers or response bodies.
  }
  return { status: 'provider_error' }
}

// Each attempt reauthorizes the exact binding. Finish projection while the
// client owns the bytes. Neither waits nor pagination retain the secret.
const attempt = async (tokenPath, handler, context, decode, timeout) => {
  const client = createServiceClient({ tokenPath })
  let timer
  let result
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      resolve({ status: 'timeout' })
      client.invalidate()
    }, timeout)
  })
  try {
    const request = client.withSecret(context.binding, async (secret, signal) => {
      result = await project(handler, { ...context, secret, signal }, decode)
    })
    return await Promise.race([deadline, request.then(() => result)])
  } catch (error) {
    return clientFailure(error, context.connection)
  } finally {
    clearTimeout(timer)
  }
}

export const createRunner = tokenPath => {
  const cooldown = new Map()

  return async (handler, context, decode, deadline) => {
    const { accountId } = context.binding
    const now = performance.now()
    for (const [account, until] of cooldown) {
      if (until <= now) cooldown.delete(account)
    }
    if (cooldown.has(accountId)) {
      return { status: 'rate_limited', retryAfterMs: Math.ceil(cooldown.get(accountId) - now) }
    }

    for (const backoff of [250, 500, 1000]) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) return { status: 'timeout' }
      const result = await attempt(tokenPath, handler, context, decode, Math.min(remaining, 4000))
      if (!['timeout', 'rate_limited', 'unavailable'].includes(result.status)) return result
      const wait = Math.max(backoff + Math.floor(Math.random() * 100), result.retryAfterMs ?? 0)
      if (result.status === 'rate_limited') cooldown.set(accountId, performance.now() + wait)
      if (backoff === 1000 || wait > 2000 || performance.now() + wait >= deadline) return result
      await delay(wait)
    }
  }
}
