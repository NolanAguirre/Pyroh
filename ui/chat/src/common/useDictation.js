import { useAudioDictation } from 'component-library'
import createChatApi from './chatApi.js'
import { matchSpeechCommand } from './speechCommands.js'

const api = createChatApi()

const useDictation = ({ sessionId, mode, onProgress, onFinal, deferRewrite = false, client = api }) => {
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: client.transcribeAudio,
    rewriteTranscript: deferRewrite ? undefined : (text, options) => matchSpeechCommand(text)
      ? Promise.resolve({ text }) : client.rewriteTranscript(text, options),
    onProgress,
    onFinal,
  })
}

export default useDictation
