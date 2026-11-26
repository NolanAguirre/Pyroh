const createHttpTts = require('./httpTts')

const createKokoro = ({ url, defaultVoice = 'af_heart' }) => {
  return createHttpTts({ url, defaultVoice, name: 'Local Kokoro' })
}

module.exports = createKokoro
