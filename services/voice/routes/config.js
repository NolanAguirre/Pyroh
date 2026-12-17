const config = require('../config')
const { providers, defaultProvider } = require('../providers')
const { localRecorder } = require('./recorder')

const voiceConfig = (req, res) => {
  res.set('Cache-Control', 'no-store')
  return res.json({
    speechAvailable: config.speechAvailable,
    localRecorder: localRecorder(req),
    recorderPort: config.recorderPort,
    ttsAvailable: providers.some(provider => provider.id === defaultProvider && provider.available),
    wavenetAvailable: config.wavenetAvailable,
    providers: providers.map(({ id, available }) => ({ id, available })),
    defaultProvider,
  })
}

module.exports = voiceConfig
