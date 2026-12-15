const createHttpTts = require('./httpTts')

const createKokoro = ({ url, defaultVoice, available }) => {
  const id = 'kokoro'
  const engine = createHttpTts({
    url, name: 'Local Kokoro', provider: id,
    catalogPath: 'options',
    synthesisPath: 'run',
    normalizeCatalog: options => {
      const voices = options?.voices
      const configured = Array.isArray(voices) && voices.some(voice => voice?.id === defaultVoice)
      return { available: true, voices, defaultVoice: configured ? defaultVoice : 'af_heart' }
    },
    synthesisForVoice: voice => ({
      model: 'hexgrad/Kokoro-82M',
      languageCode: voice.id[0],
      audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000 },
    }),
  })
  return { id, available, ...engine }
}

module.exports = createKokoro
