export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export const createError = (status, message, details = {}) => Object.assign(new Error(message), { status, details })

const validateString = (value, name, maximum) => {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) {
    throw createError(400, `${name} must be a nonempty string of at most ${maximum} characters`)
  }
  return value.trim()
}

const validateModel = value => {
  const model = validateString(value, 'model', 256)
  const segments = model.split('/')
  if (segments.length < 2 || !segments.every(segment => /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(segment))) {
    throw createError(400, 'model must be an exact owner/app endpoint ID with optional subpaths, without URL encoding or traversal')
  }
  return model
}

const validateRequestId = value => {
  const requestId = validateString(value, 'request_id', 128)
  if (!/^[a-zA-Z0-9_-]+$/.test(requestId)) throw createError(400, 'Invalid request_id')
  return requestId
}

const hasFailure = value => isObject(value) && (
  (value.error !== undefined && value.error !== null && value.error !== false && value.error !== '') ||
  Boolean(value.error_type) || ['FAILED', 'ERROR', 'CANCELLED'].includes(value.status)
)

const createFalClient = config => {
  const active = new Set()
  const maximumBytes = 16 * 1024 * 1024
  let stopped = false

  const redact = value => {
    const serialized = JSON.stringify(value)
    if (!config.apiKey) return value
    const escapedKey = JSON.stringify(config.apiKey).slice(1, -1)
    return JSON.parse(serialized.replaceAll(escapedKey, '[REDACTED]').replaceAll(encodeURIComponent(config.apiKey), '[REDACTED]'))
  }

  const errorPayload = error => redact({
    error: error.status ? error.message : 'FAL request failed',
    ...(error.details || {})
  })

  const requestJson = async (url, body) => {
    if (stopped) throw createError(503, 'FAL service is shutting down')
    if (!config.apiKey) throw createError(503, 'FAL credentials are not configured')
    if (!['https://api.fal.ai', 'https://queue.fal.run'].includes(url.origin)) {
      throw createError(500, 'Invalid upstream host')
    }
    const controller = new AbortController()
    active.add(controller)
    const timeout = setTimeout(() => controller.abort(), 30000)
    try {
      const upstream = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Key ${config.apiKey}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: controller.signal
      })
      if (upstream.status >= 300 && upstream.status < 400) throw createError(502, 'FAL upstream redirect refused')
      if (Number(upstream.headers.get('content-length')) > maximumBytes) throw createError(502, 'FAL response exceeds 16 MiB')
      const chunks = []
      let size = 0
      if (upstream.body) {
        for await (const chunk of upstream.body) {
          size += chunk.byteLength
          if (size > maximumBytes) throw createError(502, 'FAL response exceeds 16 MiB')
          chunks.push(chunk)
        }
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      let data
      try {
        data = JSON.parse(raw)
      } catch {
        throw createError(upstream.ok ? 502 : upstream.status, 'FAL returned a non-JSON response', {
          upstream_status: upstream.status,
          detail: raw.slice(0, 4096)
        })
      }
      data = redact(data)
      if (!upstream.ok) throw createError(upstream.status, 'FAL upstream request failed', {
        upstream_status: upstream.status,
        upstream: data
      })
      return data
    } catch (error) {
      if (error.status) throw error
      if (controller.signal.aborted) throw createError(stopped ? 503 : 504, stopped ? 'FAL service is shutting down' : 'FAL request timed out')
      throw createError(502, 'Could not reach FAL')
    } finally {
      clearTimeout(timeout)
      active.delete(controller)
      controller.abort()
    }
  }

  const searchModels = async (options = {}) => {
    if (!isObject(options)) throw createError(400, 'Search arguments must be an object')
    const url = new URL('https://api.fal.ai/v1/models')
    for (const [name, maximum] of [['q', 512], ['category', 128], ['cursor', 4096]]) {
      if (options[name] !== undefined) url.searchParams.set(name, validateString(options[name], name, maximum))
    }
    if (options.limit !== undefined) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 100) {
        throw createError(400, 'limit must be an integer from 1 to 100')
      }
      url.searchParams.set('limit', String(options.limit))
    }
    const data = await requestJson(url)
    if (!isObject(data) || !Array.isArray(data.models)) throw createError(502, 'FAL returned an invalid model catalog')
    return { ...data, next_cursor: data.next_cursor ?? null, has_more: data.has_more ?? Boolean(data.next_cursor) }
  }

  const getModelSchema = async modelValue => {
    const model = validateModel(modelValue)
    const url = new URL('https://api.fal.ai/v1/models')
    url.searchParams.set('endpoint_id', model)
    url.searchParams.set('expand', 'openapi-3.0')
    const data = await requestJson(url)
    if (!isObject(data) || !Array.isArray(data.models)) throw createError(502, 'FAL returned an invalid model catalog')
    const entry = data.models.find(item => isObject(item) && item.endpoint_id === model)
    if (!entry) throw createError(404, 'Exact model endpoint was not found', { model })
    if (!isObject(entry.openapi)) throw createError(502, 'FAL did not provide the full model schema', { model, metadata: entry.metadata })
    return { ...entry, model }
  }

  const generateImage = async (modelValue, input) => {
    const model = validateModel(modelValue)
    if (!isObject(input)) throw createError(400, 'input must be a JSON object matching the full model schema')
    if (stopped) throw createError(503, 'FAL service is shutting down')
    if (!config.apiKey) throw createError(503, 'FAL credentials are not configured')
    let data
    try {
      // A submission is never retried: an uncertain response may still represent a paid job.
      data = await requestJson(new URL(`https://queue.fal.run/${model}`), input)
    } catch (error) {
      throw createError(error.status || 502, error.message, {
        ...error.details,
        model,
        submission_uncertain: true,
        guidance: 'Do not automatically resubmit. The job may have been accepted and charged. Recover its request ID from fal request history before deciding whether to submit again.'
      })
    }
    if (hasFailure(data)) throw createError(502, 'FAL rejected image generation', { model, upstream: data })
    if (!isObject(data) || typeof data.request_id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(data.request_id)) {
      throw createError(502, 'FAL submission did not return a usable request ID', {
        model,
        upstream: data,
        submission_uncertain: true,
        guidance: 'Do not resubmit automatically. Recover the request ID from fal request history.'
      })
    }
    return {
      ...data,
      model,
      request_id: data.request_id,
      status: typeof data.status === 'string' ? data.status : 'IN_QUEUE',
      images: [],
      has_images: false
    }
  }

  const getImageGeneration = async (modelValue, requestIdValue) => {
    const model = validateModel(modelValue)
    const requestId = validateRequestId(requestIdValue)
    const base = `https://queue.fal.run/${model.split('/').slice(0, 2).join('/')}/requests/${requestId}`
    const statusData = await requestJson(new URL(`${base}/status?logs=1`))
    if (!isObject(statusData) || typeof statusData.status !== 'string') throw createError(502, 'FAL returned an invalid queue status', { model, request_id: requestId, upstream: statusData })
    const state = { ...statusData, model, request_id: requestId, images: [], has_images: false }
    if (hasFailure(statusData)) throw createError(502, 'FAL image generation failed', state)
    if (statusData.status !== 'COMPLETED') return state
    let output
    try {
      output = await requestJson(new URL(base))
    } catch (error) {
      throw createError(error.status || 502, error.message, { ...state, ...error.details })
    }
    if (hasFailure(output)) throw createError(502, 'FAL image generation failed', { ...state, output })
    const candidates = Array.isArray(output?.images) ? output.images : isObject(output?.image) ? [output.image] : []
    const images = candidates.filter(item => isObject(item) && typeof item.url === 'string' && item.url.trim())
    return {
      ...state,
      images,
      has_images: images.length > 0,
      output,
      ...(images.length ? {} : { warning: 'The request completed without recognized image URLs. Inspect output. Completion alone does not mean image generation succeeded.' })
    }
  }

  const stop = () => {
    stopped = true
    for (const controller of active) controller.abort()
  }

  return { searchModels, getModelSchema, generateImage, getImageGeneration, errorPayload, stop }
}

export default createFalClient
