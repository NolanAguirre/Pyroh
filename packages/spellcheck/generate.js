const { setTimeout: delay } = require('node:timers/promises')

const request = async (url, options) => {
  const response = await fetch(url, options)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Generation request failed with HTTP ${response.status}`)
  }
  return response.json()
}

// All jobs for a message share the caller's deadline and abort signal.
const generate = async ({ url, messages, maxNewTokens, deadline, signal }) => {
  const endpoint = `${url.replace(/\/+$/, '')}/generate`
  const timeoutSeconds = Math.ceil((deadline - Date.now()) / 1000)
  if (timeoutSeconds < 1) throw new Error('Generation deadline exceeded')
  const job = await request(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      max_new_tokens: maxNewTokens,
      timeout_seconds: timeoutSeconds,
      transient: true,
    }),
    signal,
  })
  if (typeof job?.id !== 'string' || !/^generate__[a-z0-9_-]+$/.test(job.id)) {
    throw new Error('Invalid generation job ID')
  }

  let interval = 50
  while (Date.now() < deadline) {
    await delay(interval, undefined, { signal })
    if (Date.now() >= deadline) break
    const status = await request(`${endpoint}/${job.id}`, { signal })
    if (status?.id !== job.id) throw new Error('Mismatched generation job ID')
    if (status.state === 'done' && typeof status.result?.text === 'string') return status.result.text
    if (status.state !== 'pending' && status.state !== 'processing') {
      throw new Error('Generation failed or returned an invalid result')
    }
    interval = Math.min(400, interval * 2)
  }
  throw new Error('Generation deadline exceeded')
}

module.exports = { generate }
