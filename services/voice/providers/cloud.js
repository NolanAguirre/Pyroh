const config = require('../config')
const createWavenet = require('./wavenet')

const createCloudTts = () => {
  const wavenet = createWavenet({ url: config.wavenetUrl })

  const execute = async (signal, operation) => {
    signal.throwIfAborted()
    const controller = new AbortController()
    const attemptSignal = AbortSignal.any([signal, controller.signal])
    const timer = setTimeout(() => {
      controller.abort(Object.assign(new Error('WaveNet request timed out. Try again or use shorter text'), { status: 504 }))
    }, config.wavenetTimeoutMs)
    try {
      const result = await operation(wavenet, attemptSignal)
      attemptSignal.throwIfAborted()
      return result
    } catch (err) {
      signal.throwIfAborted()
      controller.signal.throwIfAborted()
      throw err
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  const listVoices = signal => execute(signal, (provider, attemptSignal) => provider.listVoices(attemptSignal))
  const synthesize = (text, signal, speed, voice, speakerId, options) => {
    return execute(signal, (provider, attemptSignal) => provider.synthesize(text, attemptSignal, speed, voice, speakerId, options))
  }

  return { listVoices, synthesize }
}

// OpenAI mode serves the cloud routes too, without the WaveNet deadline.
module.exports = config.openaiTts ? require('./index') : createCloudTts()
