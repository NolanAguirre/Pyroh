const { findTriggers } = require('../../../packages/prompt-triggers/index.js')

const BASE_IGNORE = ['npm', 'jsx', 'tsx', 'sqitch', 'nginx', 'vite', 'devscope', 'qwen', 'gguf', 'repo', 'env', 'cli']

// Shared by callers without loading either service's configuration or stores.
const createSpellcheck = ({ url, timeoutMs = 20000, ignoreWords = async () => [] }) => {
  const correctText = async (text, { first = true, signal, maxLength = Infinity, ...context } = {}) => {
    if (!url || typeof text !== 'string' || !text.trim() || signal?.aborted) return text
    const controller = new AbortController()
    let timer
    let abort
    try {
      const deadline = new Promise((_, reject) => {
        abort = () => {
          controller.abort()
          reject(new Error('cancelled; sending original text'))
        }
        signal?.addEventListener('abort', abort, { once: true })
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error('deadline exceeded; sending original text'))
        }, timeoutMs)
      })
      const request = async () => {
        let extraIgnore = []
        try {
          extraIgnore = await ignoreWords(context)
        } catch (error) {
          console.error(`spellcheck: workspace names unavailable: ${error.message || error}`)
        }
        controller.signal.throwIfAborted()
        const res = await fetch(`${url}/check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            first,
            triggers: findTriggers(text, { first }).map(({ start, end }) => ({ start, end })),
            ignore: [...new Set([...BASE_IGNORE, ...extraIgnore])],
          }),
          signal: controller.signal,
        })
        if (!res.ok) throw new Error(`rejected with ${res.status}`)
        const body = await res.json()
        if (typeof body?.text !== 'string' || !body.text.trim() || body.text.length > maxLength) return text
        if (Array.isArray(body.fixes) && body.fixes.length) {
          console.log(`spellcheck: ${body.fixes.map(fix => `${fix.from} -> ${fix.to}`).join(', ')}`)
        }
        return body.text
      }
      // Include workspace lookup and response parsing in the deadline.
      return await Promise.race([request(), deadline])
    } catch (error) {
      console.error(`spellcheck: failed: ${error.message || error}`)
      return text
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
  return { correctText }
}

module.exports = { BASE_IGNORE, createSpellcheck }
