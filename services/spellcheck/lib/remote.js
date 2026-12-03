const flag = (process.env.LLM_REMOTE_ENABLED || '').trim().toLowerCase()
const enabled = ['1', 'true', 'yes', 'on'].includes(flag)
const provider = (process.env.LLM_REMOTE_PROVIDER || '').trim()
const model = (process.env.LLM_REMOTE_MODEL || '').trim()
const url = (process.env.LLM_REMOTE_URL ?? 'http://127.0.0.1:6000/api/run').trim()
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

if (!enabled && !['', '0', 'false', 'no', 'off'].includes(flag)) {
  throw new Error('LLM_REMOTE_ENABLED must be true or false')
}
if (enabled) {
  const endpoint = new URL(url)
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error('LLM_REMOTE_URL must be an HTTP endpoint URL without credentials or a fragment')
  }
  if (!provider || !model) throw new Error('Remote mode requires LLM_REMOTE_PROVIDER and LLM_REMOTE_MODEL')
}

const generate = async (messages, maxNewTokens, timeoutMs, signal) => {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Generation exceeded its overall timeout')
  const timeout = AbortSignal.timeout(Math.ceil(timeoutMs))
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ provider, model, messages, max_new_tokens: maxNewTokens, timeout_seconds: timeoutMs / 1000 }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })

  let bytes = 0
  const chunks = []
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > MAX_RESPONSE_BYTES) throw new Error('Harness run response exceeds the size limit')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks, bytes).toString('utf8')
  if (!response.ok) {
    let detail
    try { detail = JSON.parse(raw).error } catch {}
    throw new Error(`Harness run HTTP ${response.status}${typeof detail === 'string' ? ': ' + detail.slice(0, 4096) : ''}`)
  }
  const result = JSON.parse(raw)
  if (typeof result?.text !== 'string' || !result.text.trim()) throw new Error('Harness run returned no text')
  return result.text
}

module.exports = { enabled, provider, model, generate }
