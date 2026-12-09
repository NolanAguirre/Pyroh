import { useAudioDictation } from 'component-library'
import createChatApi from './chatApi.js'

const api = createChatApi()

const useDictation = ({ sessionId, mode, onFinal }) => {
  return useAudioDictation({
    scopeKey: sessionId,
    contextKey: mode,
    transcribeAudio: api.transcribeAudio,
    rewriteTranscript: api.rewriteTranscript,
    onFinal,
  })
}

export default useDictation
