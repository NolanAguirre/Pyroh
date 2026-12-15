const createHttpTts = require('./httpTts')

const createKokoro = ({ url, defaultVoice = 'af_heart', available }) => {
  const id = 'kokoro'
  const engine = createHttpTts({
    url, defaultVoice, name: 'Local Kokoro', provider: id,
    synthesisForVoice: voice => ({
      model: 'hexgrad/Kokoro-82M',
      languageCode: voice.id[0],
      audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000 },
    }),
  })
  return { id, available, ...engine }
}

module.exports = createKokoro
