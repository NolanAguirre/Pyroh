const express = require('express')
const config = require('./config')
const voiceConfig = require('./routes/config')
const transcriptions = require('./routes/transcriptions')
const speech = require('./routes/speech')
const voices = require('./routes/voices')
const wavenetSpeech = require('./routes/wavenetSpeech')
const wavenetVoices = require('./routes/wavenetVoices')
const speechAligned = require('./routes/speechAligned')
const wavenetSpeechAligned = require('./routes/wavenetSpeechAligned')

const createVoiceService = () => {
  const app = express()
  app.get('/api/voice/config', voiceConfig)
  app.post('/api/voice/recorder', require('./routes/recorder').recorder)
  app.get('/api/voice/voices', voices)
  app.post('/api/voice/transcriptions', transcriptions)
  app.post('/api/voice/rewrite', require('./routes/rewrite'))
  app.post('/api/voice/speech', speech)
  app.post('/api/voice/wavenet/speech', wavenetSpeech)
  app.post('/api/voice/speech/aligned', speechAligned)
  app.post('/api/voice/wavenet/speech/aligned', wavenetSpeechAligned)
  app.get('/api/voice/wavenet/voices', wavenetVoices)

  const start = () => {
    const server = app.listen(config.port, config.host, () => {
      process.stdout.write(`voice API listening on http://${config.host}:${config.port}\n`)
    })
    const stop = () => {
      server.close()
      server.closeAllConnections()
    }
    server.once('error', err => {
      process.stderr.write(`${err.message}\n`)
      process.exitCode = 1
    })
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    server.once('close', () => {
      process.removeListener('SIGINT', stop)
      process.removeListener('SIGTERM', stop)
    })
    return server
  }

  return { start }
}

if (require.main === module) createVoiceService().start()

module.exports = createVoiceService
