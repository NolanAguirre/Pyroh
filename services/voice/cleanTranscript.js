const config = require('./config')

const cleanTranscript = async (text, signal) => {
  signal?.throwIfAborted()
  if (typeof text !== 'string' || !text.trim()) return text
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 60000)
  timeout.unref()
  try {
    signal?.throwIfAborted()
    const response = await fetch(config.rewriteUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: controller.signal,
      redirect: 'error',
    })
    if (!response.ok) throw new Error(`Speech rewrite HTTP ${response.status}`)
    const body = await response.json()
    signal?.throwIfAborted()
    return typeof body?.text === 'string' && body.text.trim() ? body.text : text
  } catch (error) {
    signal?.throwIfAborted()
    process.stderr.write(`Speech rewrite kept original transcript: ${error.message}\n`)
    return text
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
}

module.exports = cleanTranscript
