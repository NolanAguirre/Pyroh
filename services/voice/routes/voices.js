const config = require('../config')
const createPiper = require('../providers/piper')

const piper = createPiper({ url: config.piperUrl, defaultVoice: config.piperVoice })
const fallback = () => ({
  available: false,
  defaultVoice: config.piperVoice,
  voices: config.piperVoice ? [{ id: config.piperVoice, label: createPiper.voiceLabel(config.piperVoice), speakers: [] }] : [],
})

const voices = async (req, res) => {
  res.set('Cache-Control', 'no-store')
  if (!config.ttsAvailable) return res.json(fallback())
  try {
    return res.json(await piper.listVoices())
  } catch {
    return res.json(fallback())
  }
}

module.exports = voices
