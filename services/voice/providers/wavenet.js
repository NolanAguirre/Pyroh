const { applyPronunciation } = require('../../wavenet/pronunciation')
const createHttpTts = require('./httpTts')

const createWavenet = ({ url, available, timeoutMs }) => {
  const id = 'wavenet'
  const engine = createHttpTts({
    url, name: 'WaveNet', provider: id, catalogTimeoutMs: null, exposeProviderErrors: true,
    prepare: (text, { pitch = 0, pronunciationDictionary = [] }) => ({
      fields: { pitch, pronunciationDictionary },
      cache: { pitch, text: applyPronunciation(text, pronunciationDictionary).trim() },
    }),
  })

  const execute = async (signal, operation) => {
    signal.throwIfAborted()
    const controller = new AbortController()
    const attemptSignal = AbortSignal.any([signal, controller.signal])
    const timer = setTimeout(() => {
      controller.abort(Object.assign(new Error('WaveNet request timed out. Try again or use shorter text'), { status: 504 }))
    }, timeoutMs)
    try {
      const result = await operation(attemptSignal)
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

  const listVoices = signal => execute(signal, engine.listVoices)
  const synthesize = (text, signal, speed, voice, speakerId, options) => {
    return execute(signal, attemptSignal => engine.synthesize(text, attemptSignal, speed, voice, speakerId, options))
  }

  return { id, available, synthesize, listVoices, supportsPitch: true, supportsPronunciation: true }
}

module.exports = createWavenet
