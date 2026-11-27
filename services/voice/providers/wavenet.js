const createHttpTts = require('./httpTts')

const createWavenet = ({ url }) => {
  const { synthesize, listVoices } = createHttpTts({ url, name: 'WaveNet', provider: 'wavenet', catalogTimeoutMs: null, exposeProviderErrors: true, wavenet: true })
  return { synthesize, listVoices }
}

module.exports = createWavenet
