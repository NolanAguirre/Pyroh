const createHttpTts = require('./httpTts')

const createWavenet = ({ url }) => {
  const { synthesize, listVoices } = createHttpTts({ url, name: 'WaveNet' })
  return { synthesize, listVoices }
}

module.exports = createWavenet
