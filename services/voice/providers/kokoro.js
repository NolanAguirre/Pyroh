const createHttpTts = require('./httpTts')

const createKokoro = ({ url, defaultVoice = 'af_heart' }) => {
  return createHttpTts({
    url, defaultVoice, name: 'Local Kokoro', provider: 'kokoro',
    synthesisForVoice: voice => ({
      model: 'hexgrad/Kokoro-82M',
      languageCode: voice.id[0],
      audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 24000 },
    }),
  })
}

module.exports = createKokoro
