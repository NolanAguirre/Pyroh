import { useAudioDictation } from 'component-library'
import createChatApi from './chatApi.js'
import { matchSpeechCommand } from './speechCommands.js'

const api = createChatApi()

const rewriteTranscript = (text, options) => matchSpeechCommand(text)
  ? Promise.resolve({ text }) : api.rewriteTranscript(text, options)

const useDictation = ({ sessionId, mode, onProgress, onFinal, deferRewrite = false }) => {
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: api.transcribeAudio,
    rewriteTranscript: deferRewrite ? undefined : rewriteTranscript,
    onProgress,
    onFinal,
  })
}

export default useDictation
