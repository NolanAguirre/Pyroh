const config = require('../config')
const createKokoro = require('./kokoro')
const createPiper = require('./piper')
const createOpenai = require('./openai')

const createTts = () => {
  if (config.openaiTts) {
    return createOpenai({
      apiKey: config.openaiApiKey, model: config.openaiTtsModel, defaultVoice: config.openaiTtsVoice, timeoutMs: config.ttsTimeoutMs,
    })
  }

  const kokoro = createKokoro({ url: config.kokoroUrl, defaultVoice: config.kokoroVoice })
  const piper = createPiper({ url: config.piperUrl, defaultVoice: config.piperVoice })

  const execute = async (signal, operation) => {
    signal.throwIfAborted()
    try {
      if (await kokoro.isReady(signal)) return await operation(kokoro)
    } catch (err) {
      // Preserve request errors. Transport, metadata, and availability failures can retry locally.
      if (signal.aborted || (err.status && ![429, 502, 503, 504].includes(err.status))) throw err
    }
    signal.throwIfAborted()
    return operation(piper)
  }

  const listVoices = signal => execute(signal, provider => provider.listVoices(signal))
  const synthesize = (text, signal, speed, voice, speakerId, options) => {
    // Each attempt resolves and caches its own identity, including a Piper retry after Kokoro fails.
    return execute(signal, provider => provider.synthesize(text, signal, speed, voice, speakerId, options))
  }

  return { listVoices, synthesize }
}

module.exports = createTts()
