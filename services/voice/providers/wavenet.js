const createHttpTts = require('./httpTts')

const createWavenet = ({ url }) => {
  const { synthesize, listVoices } = createHttpTts({ url, name: 'WaveNet', catalogTimeoutMs: null })
  return { synthesize, listVoices }
}

module.exports = createWavenet
