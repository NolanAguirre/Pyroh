const config = require('../config')
const createKokoro = require('./kokoro')
const createPiper = require('./piper')
const createOpenai = require('./openai')
const createWavenet = require('./wavenet')

const createTts = () => {
  const providers = [
    createKokoro({ url: config.kokoroUrl, defaultVoice: config.kokoroVoice, available: config.localTtsAvailable }),
    createPiper({ url: config.piperUrl, defaultVoice: config.piperVoice, available: config.localTtsAvailable }),
    createWavenet({ url: config.wavenetUrl, timeoutMs: config.wavenetTimeoutMs, available: config.wavenetAvailable }),
    createOpenai({
      apiKey: config.openaiApiKey, model: config.openaiTtsModel, defaultVoice: config.openaiTtsVoice, timeoutMs: config.ttsTimeoutMs,
    }),
  ]
  const byId = new Map(providers.map(provider => [provider.id, provider]))
  const defaultProvider = config.ttsProvider
  const defaults = [...new Set([defaultProvider, ...config.ttsFallbacks])]
    .map(id => byId.get(id)).filter(provider => provider?.available)

  const select = requested => {
    const chosen = byId.get(requested === undefined ? defaultProvider : requested)
    if (!chosen) return { error: 'Unknown TTS provider' }
    if (!chosen.available) return { error: 'TTS provider is unavailable' }

    // Explicit choices, including the legacy WaveNet routes, stay on that provider.
    const candidates = requested === undefined ? defaults : [chosen]
    const execute = async (signal, operation) => {
      for (const provider of candidates) {
        signal.throwIfAborted()
        const controller = new AbortController()
        const attemptSignal = AbortSignal.any([signal, controller.signal])
        try {
          if (provider.isReady && !await provider.isReady(attemptSignal)) {
            throw Object.assign(new Error(`${provider.id} is not ready`), { status: 503 })
          }
          return await operation(provider, attemptSignal)
        } catch (err) {
          signal.throwIfAborted()
          if (provider === candidates.at(-1) || (err.status && ![429, 502, 503, 504].includes(err.status))) throw err
        } finally {
          // Stop remaining sentence workers before retrying the page with a different voice.
          controller.abort()
        }
      }
    }
    return { execute }
  }

  return { providers, defaultProvider, select }
}

module.exports = createTts()
