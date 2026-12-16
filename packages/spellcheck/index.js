const { on } = require('node:events')
const { MessageChannel, Worker } = require('node:worker_threads')
const { pickWords } = require('./picker.js')

const BASE_IGNORE = ['npm', 'jsx', 'tsx', 'sqitch', 'nginx', 'vite', 'devscope', 'qwen', 'gguf', 'repo', 'env', 'cli']

// Keep one dictionary per process. Each check owns its reply port so closing
// it cancels only that check, even when other callers are selecting words.
let worker
const getWorker = () => {
  if (worker) return worker
  const current = new Worker(require.resolve('./check.js'))
  const reset = () => {
    if (worker === current) worker = null
  }
  current.once('error', error => {
    console.error('spellcheck worker failed:', error.message)
    reset()
  })
  current.once('exit', reset)
  current.unref()
  worker = current
  return current
}

const checkText = async (text, { first, ignore, url, deadline, signal }) => {
  const { port1, port2 } = new MessageChannel()
  try {
    getWorker().postMessage({ text, first, ignore, deadline, port: port2 }, [port2])
    for await (const [message] of on(port1, 'message', { signal, close: ['close'] })) {
      if (signal.aborted || Date.now() >= deadline) break
      if (!message.words) return message.text
      const picks = await pickWords(message.words, { url, deadline, signal })
      if (signal.aborted || Date.now() >= deadline) break
      port1.postMessage(picks)
    }
    return text
  } finally {
    port1.close()
  }
}

const createSpellcheck = ({ url, timeoutMs = 20000, ignoreWords = async () => [] }) => {
  const correctText = async (text, { first = true, signal, maxLength = Infinity, ...context } = {}) => {
    if (!url || typeof text !== 'string' || !text.trim() || signal?.aborted) return text
    const deadline = Date.now() + timeoutMs
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timer = setTimeout(abort, timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const cancelled = new Promise(resolve => {
        controller.signal.addEventListener('abort', () => resolve(text), { once: true })
      })
      const request = async () => {
        let extraIgnore = []
        try {
          extraIgnore = await ignoreWords({ ...context, signal: controller.signal })
        } catch (error) {
          console.error('spellcheck: workspace names unavailable:', error.message)
        }
        if (controller.signal.aborted || Date.now() >= deadline) return text
        const ignore = [...new Set([...BASE_IGNORE, ...extraIgnore])]
        return checkText(text, { first, ignore, url, deadline, signal: controller.signal })
      }
      // A lookup or generation may not observe cancellation immediately.
      const result = await Promise.race([request(), cancelled])
      if (controller.signal.aborted || Date.now() >= deadline) return text
      if (typeof result !== 'string' || !result.trim() || result.length > maxLength) return text
      return result
    } catch {
      return text
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
  }
  return { correctText }
}

module.exports = { BASE_IGNORE, createSpellcheck }
