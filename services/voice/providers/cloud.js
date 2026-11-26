const config = require('../config')
const createWavenet = require('./wavenet')
const createPiper = require('./piper')

const createCloudTts = () => {
  const wavenet = createWavenet({ url: config.wavenetUrl })
  const piper = createPiper({ url: config.piperUrl, defaultVoice: config.piperVoice })

  const execute = async (signal, operation) => {
    signal.throwIfAborted()
    const controller = new AbortController()
    const attemptSignal = AbortSignal.any([signal, controller.signal])
    const timer = setTimeout(() => controller.abort(), config.wavenetTimeoutMs)
    try {
      const result = await operation(wavenet, attemptSignal)
      attemptSignal.throwIfAborted()
      return result
    } catch (err) {
      // All upstream failures can use Piper, but caller cancellation cannot.
      signal.throwIfAborted()
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
    signal.throwIfAborted()
    return operation(piper, signal)
  }

  const listVoices = signal => execute(signal, (provider, attemptSignal) => provider.listVoices(attemptSignal))
  const synthesize = (text, signal, speed, voice, speakerId) => {
    return execute(signal, (provider, attemptSignal) => provider.synthesize(text, attemptSignal, speed, voice, speakerId))
  }

  return { listVoices, synthesize }
}

module.exports = createCloudTts()
