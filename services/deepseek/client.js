const http = require('node:http')
const https = require('node:https')
const { isIPv4 } = require('node:net')
const storage = require('./storage')

const DEEPSEEK_URL = process.env.DEEPSEEK_URL
const DEEPSEEK_TOKEN = process.env.DEEPSEEK_TOKEN
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-ai/DeepSeek-V4.1-Flash-1214'
const MAX_REQUEST = 2 * 1024 * 1024
const MAX_RESPONSE = 1024 * 1024

const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)
const validJobId = id => typeof id === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)
const nonempty = value => typeof value === 'string' && value.trim().length > 0

const payload = ({ jobId, sourceId, instructions, transcript, previousAggregate, requireMemory }) => {
  if (!validJobId(jobId) || !validId(sourceId) || !nonempty(instructions) || !nonempty(transcript) ||
    typeof previousAggregate !== 'string' || typeof requireMemory !== 'boolean') {
    throw new Error('Invalid DeepSeek summary request')
  }
  const request = { jobId, sourceId, instructions, transcript, previousAggregate, requireMemory }
  if (Buffer.byteLength(JSON.stringify({ ...request, model: DEEPSEEK_MODEL })) > MAX_REQUEST) {
    throw new Error('DeepSeek summary request too large')
  }
  return request
}

const validCount = value => Number.isSafeInteger(value) && value >= 0
const validResult = (value, jobId, model) => value?.jobId === jobId && value.model === model &&
  nonempty(value.model) && nonempty(value.text) && !Object.hasOwn(value, 'error') &&
  validCount(value.inputTokens) && validCount(value.outputTokens)

const endpoint = provider => {
  const managed = provider === 'runpod'
  const config = managed ? storage.bridge() : { url: DEEPSEEK_URL, token: DEEPSEEK_TOKEN, runId: null }
  if (!config) return null
  const { url, token, runId, expiresAt } = config
  if (managed && (!validId(runId) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())) return null
  if (!nonempty(url) || typeof token !== 'string' || !/^[!-~]{1,8192}$/.test(token)) {
    throw new Error('Invalid DeepSeek endpoint configuration')
  }
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Invalid DeepSeek endpoint URL')
  }
  const { origin, hostname, protocol, username, password } = parsed
  const local = hostname === 'localhost' || hostname === '[::1]' || (isIPv4(hostname) && hostname.startsWith('127.'))
  if (username || password || (url !== origin && url !== origin + '/') ||
    (protocol !== 'https:' && !(protocol === 'http:' && local)) ||
    (managed && !/^https:\/\/[a-z0-9-]+-8080\.proxy\.runpod\.net$/.test(origin))) {
    throw new Error('Unsafe DeepSeek endpoint URL')
  }
  if (!nonempty(DEEPSEEK_MODEL) || DEEPSEEK_MODEL.length > 512) throw new Error('Invalid DEEPSEEK_MODEL')
  return { origin, token, runId, expiresAt }
}

const sameEndpoint = (a, b) => a?.origin === b?.origin && a?.token === b?.token && a?.runId === b?.runId

// Native requests never follow redirects. Bound both idle time between
// heartbeats and total runtime, even if a peer streams blank lines forever.
const send = (target, signal, request) => new Promise((resolve, reject) => {
  const body = request && JSON.stringify({ ...request, model: DEEPSEEK_MODEL })
  const headers = { Authorization: `Bearer ${target.token}` }
  if (body) {
    headers['Content-Type'] = 'application/json'
    headers['Content-Length'] = Buffer.byteLength(body)
  }
  const transport = target.origin.startsWith('https:') ? https : http
  const route = body ? '/v1/summary' : '/healthz'
  const timeout = Math.min(body ? 900000 : 15000, (target.expiresAt ?? Infinity) - Date.now())
  if (timeout <= 0) throw new Error('Expired DeepSeek endpoint')
  const req = transport.request(target.origin + route, {
    method: body ? 'POST' : 'GET', headers, signal, agent: false,
  })
  const fail = () => {
    clearTimeout(timer)
    req.destroy()
    reject(new Error('DeepSeek request failed'))
  }
  const timer = setTimeout(fail, timeout)
  req.once('error', fail)
  req.setTimeout(45000, fail)
  req.once('response', response => {
    const mime = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
    const limit = body ? MAX_RESPONSE : 16384
    response.once('error', fail)
    if (response.statusCode !== 200 || mime !== (body ? 'application/x-ndjson' : 'application/json') ||
      Number(response.headers['content-length']) > limit) return fail()
    const chunks = []
    let size = 0
    response.on('data', chunk => {
      size += chunk.length
      if (size > limit) return fail()
      chunks.push(chunk)
    })
    response.once('end', () => {
      clearTimeout(timer)
      if (!response.complete) return fail()
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
        if (body && raw.trim().includes('\n')) return fail()
        resolve(JSON.parse(raw))
      } catch {
        fail()
      }
    })
  })
  req.end(body)
})

const health = async (target, signal) => {
  const value = await send(target, signal)
  if (value?.ready !== true || value.model !== DEEPSEEK_MODEL) throw new Error('DeepSeek worker unavailable')
}

const summarize = async (target, signal, request) => {
  const value = await send(target, signal, request)
  if (!validResult(value, request.jobId, DEEPSEEK_MODEL) || Object.keys(value).length !== 5) {
    throw new Error('Invalid DeepSeek summary response')
  }
  return { ...value, completedAt: Date.now() }
}

module.exports = { model: DEEPSEEK_MODEL, validJobId, payload, validResult, endpoint, sameEndpoint, health, summarize }
