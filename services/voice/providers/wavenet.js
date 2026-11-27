const createHttpTts = require('./httpTts')

const createWavenet = ({ url }) => {
  const { synthesize, listVoices } = createHttpTts({ url, name: 'WaveNet', catalogTimeoutMs: null, exposeProviderErrors: true, wavenet: true })
  return { synthesize, listVoices }
}

module.exports = createWavenet
