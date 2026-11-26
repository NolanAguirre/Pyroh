const { TextToSpeechClient } = require('@google-cloud/text-to-speech')
const config = require('./config')
const { splitText, readPcm, combinePcm } = require('./audio')

const failure = (message, status) => Object.assign(new Error(message), { status })

const abortable = (work, signal) => new Promise((resolve, reject) => {
  const abort = () => reject(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
})

const createEngine = () => {
  // The SDK discovers ADC, including GOOGLE_APPLICATION_CREDENTIALS.
  const client = new TextToSpeechClient({
    'grpc.max_receive_message_length': config.maxAudioBytes + 65536,
    'grpc.max_send_message_length': 32768
  })
  const active = new Set()
  let initialization = null
  let catalog = null
  let catalogExpires = 0
  let cloudAvailable = null
  let stopped = false

  const invoke = async (method, request, context) => {
    const { signal, deadline } = context
    signal.throwIfAborted()
    initialization ||= client.initialize()
    await abortable(initialization, signal)
    signal.throwIfAborted()
    const timeout = deadline - Date.now()
    if (timeout <= 0) throw failure('WaveNet request timed out', 504)
    // Disable retries and cancel the SDK call on disconnect or total deadline.
    const response = await abortable(client[method](request, {
      timeout,
      retry: null,
      signal
    }), signal)
    signal.throwIfAborted()
    return response[0]
  }

  const loadCatalog = async context => {
    if (catalog && Date.now() < catalogExpires) return catalog
    const response = await invoke('listVoices', {}, context)
    if (!Array.isArray(response.voices) || response.voices.length > 4096) {
      throw failure('WaveNet returned an invalid voice catalog', 502)
    }
    const voices = response.voices.filter(voice => typeof voice.name === 'string' && voice.name.length <= 128 && /^[a-z]{2,3}-[A-Za-z0-9-]+-Wavenet-[A-Z]$/.test(voice.name))
    const unique = new Map(voices.map(voice => [voice.name, {
      id: voice.name,
      label: voice.name,
      speakers: []
    }]))
    if (!unique.has(config.defaultVoice)) throw failure('Configured WaveNet voice is unavailable', 503)
    catalog = [...unique.values()].sort((a, b) => a.id.localeCompare(b.id))
    catalogExpires = Date.now() + config.catalogTtlMs
    cloudAvailable = true
    return catalog
  }

  const run = async (signal, work) => {
    if (stopped) throw failure('WaveNet is stopping', 503)
    if (active.size >= config.maxConcurrency) throw failure('WaveNet is busy', 503)
    const controller = new AbortController()
    const cancel = () => controller.abort(failure('WaveNet request cancelled', 499))
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(() => controller.abort(failure('WaveNet request timed out', 504)), config.timeoutMs)
    const context = { signal: controller.signal, deadline: Date.now() + config.timeoutMs }
    active.add(controller)
    try {
      context.signal.throwIfAborted()
      return await work(context)
    } catch (error) {
      if (error.status !== 499) {
        cloudAvailable = false
        catalogExpires = 0
      }
      if (error.status) throw error
      throw failure('WaveNet provider failed', error.code === 4 ? 504 : 502)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      active.delete(controller)
    }
  }

  const voices = signal => run(signal, async context => {
    const entries = await loadCatalog(context)
    return { available: cloudAvailable === true, defaultVoice: config.defaultVoice, voices: entries }
  })

  const synthesize = ({ text, voice, speed }, signal) => run(signal, async context => {
    const entries = await loadCatalog(context)
    const name = entries.some(entry => entry.id === voice) ? voice : config.defaultVoice
    const languageCode = name === config.defaultVoice && config.languageCode ? config.languageCode : name.split('-Wavenet-')[0]
    const parts = []
    let size = 44
    for (const chunk of splitText(text)) {
      context.signal.throwIfAborted()
      const response = await invoke('synthesizeSpeech', {
        input: { text: chunk },
        voice: { name, languageCode },
        audioConfig: { audioEncoding: 'LINEAR16', speakingRate: speed, sampleRateHertz: config.sampleRate }
      }, context)
      const pcm = readPcm(response.audioContent)
      size += pcm.length
      if (size > config.maxAudioBytes) throw failure('WaveNet audio exceeds the output limit', 502)
      parts.push(pcm)
    }
    context.signal.throwIfAborted()
    const audio = combinePcm(parts)
    cloudAvailable = true
    return audio
  })

  const status = () => ({ ok: !stopped, provider: 'wavenet', cloudAvailable, active: active.size, maxConcurrency: config.maxConcurrency })

  const stop = () => {
    stopped = true
    for (const controller of active) controller.abort(failure('WaveNet is stopping', 503))
    if (initialization) initialization.then(() => client.close()).catch(() => {})
  }

  return { voices, synthesize, status, stop }
}

module.exports = createEngine
