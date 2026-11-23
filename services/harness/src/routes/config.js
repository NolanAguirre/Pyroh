const config = require('../config')

const configRoute = (_req, res) => {
  return res.set('Cache-Control', 'no-store').json({
    spellcheck: Boolean(config.spellcheckUrl),
    sessionNaming: Boolean(config.categorizerUrl),
    transcription: { configured: Boolean(config.openaiApiKey) },
  })
}

module.exports = configRoute
