import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import express from 'express'

const createProxy = config => {
  const active = new Set()
  const methods = new Set(['GET', 'POST', 'PUT'])
  const requestHeaders = new Set([
    'accept',
    'x-fal-request-timeout',
    'x-fal-request-start-timeout',
    'x-fal-runner-hint',
    'x-fal-queue-priority',
    'x-fal-object-lifecycle-preference',
    'x-fal-store-io',
    'x-fal-no-retry',
    'x-fal-retry-config',
    'x-fal-tags',
    'x-fal-workflow-envelope'
  ])
  const excludedResponseHeaders = new Set([
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'transfer-encoding', 'upgrade',
    'content-length', 'content-encoding', 'set-cookie', 'set-cookie2'
  ])

  const prepare = (request, response, next) => {
    if (!methods.has(request.method)) {
      response.set('Allow', 'GET, POST, PUT')
      return response.status(405).json({ error: 'Method not allowed' })
    }

    const target = request.get('x-fal-target-url')
    if (!target) return response.status(400).json({ error: 'Missing x-fal-target-url header' })

    let url
    try {
      url = new URL(target)
    } catch {
      return response.status(412).json({ error: 'Invalid FAL target URL' })
    }

    const allowedHost = ['fal.ai', 'fal.run'].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))
    if (!allowedHost || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) {
      return response.status(412).json({ error: 'Target must be an HTTPS FAL URL on port 443 without credentials or a fragment' })
    }

    const hasBody = request.headers['transfer-encoding'] !== undefined || Number(request.headers['content-length'] || 0) > 0
    if (hasBody && !request.is('application/json')) {
      return response.status(415).json({ error: 'Request body must use application/json' })
    }
    if (hasBody && request.method === 'GET') {
      return response.status(400).json({ error: 'GET requests must not include a body' })
    }
    if (!config.apiKey) return response.status(503).json({ error: 'FAL credentials are not configured' })

    response.locals.target = url
    return next()
  }

  const forward = async (request, response) => {
    const body = request.body?.length ? request.body : undefined
    if (body) {
      try {
        JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body))
      } catch {
        return response.status(400).json({ error: 'Send valid UTF-8 JSON' })
      }
    }

    const headers = new Headers({ authorization: `Key ${config.apiKey}` })
    for (const name of requestHeaders) {
      const value = request.get(name)
      if (value) headers.set(name, value)
    }
    if (body) headers.set('content-type', 'application/json')

    const controller = new AbortController()
    const abort = () => controller.abort()
    active.add(controller)
    response.once('close', abort)

    try {
      const upstream = await fetch(response.locals.target, {
        method: request.method,
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal
      })
      const excluded = new Set(excludedResponseHeaders)
      for (const name of (upstream.headers.get('connection') || '').split(',')) {
        excluded.add(name.trim().toLowerCase())
      }
      response.status(upstream.status)
      for (const [name, value] of upstream.headers) {
        if (!excluded.has(name)) response.setHeader(name, value)
      }
      if (!upstream.body) return response.end()

      // Flush SSE headers and let pipeline handle backpressure and disconnects.
      response.flushHeaders()
      await pipeline(Readable.fromWeb(upstream.body), response)
    } catch {
      if (response.destroyed) return
      if (response.headersSent) return response.destroy()
      return response.status(502).json({ error: 'FAL upstream request failed' })
    } finally {
      response.off('close', abort)
      active.delete(controller)
      controller.abort()
    }
  }

  const stop = () => {
    for (const controller of active) controller.abort()
  }

  return {
    handle: [prepare, express.raw({ type: () => true, limit: '32mb', inflate: false }), forward],
    stop
  }
}

export default createProxy
