// WAVs are cached by processed text and effective engine settings, including voice, speaker and speed.
// Kokoro and Piper have separate identities, and aligned speech also caches sentence WAVs.
const tts = require('../providers')
const createSpeechRoute = require('../speechRoute')

module.exports = createSpeechRoute({ tts }).handlers
